// Runs a single-user Workforce engine on this machine at http://127.0.0.1:8085,
// with Excelsior, a SQLite database and generated keys under ~/.workforce/personal.
//
// On first start it seeds the owner's worker and the flows in
// examples/personal/personal.yaml. Later starts keep any edits made in Excelsior.
import { randomBytes, randomUUID } from "node:crypto";
import { access, chmod, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const origin = "http://127.0.0.1:8085";
const directory = join(homedir(), ".workforce", "personal");
const excelsiorBuild = fileURLToPath(new URL("../../excelsior/build/", import.meta.url));
const flowsFile = fileURLToPath(new URL("../../examples/personal/personal.yaml", import.meta.url));
const reloadMarker = join(directory, "pending-engine-reload");

process.umask(0o077);
await access(join(excelsiorBuild, "index.html"));
await mkdir(directory, { recursive: true, mode: 0o700 });
await chmod(directory, 0o700);

/**
 * Reads a generated setting, creating it on first use.
 */
async function setting(name, initial) {
    const path = join(directory, name);
    try {
        await writeFile(path, `${initial}\n`, { flag: "wx", mode: 0o600 });
    } catch (error) {
        if (error.code !== "EEXIST") {
            throw error;
        }
    }
    return (await readFile(path, "utf8")).trim();
}

const publicKey = join(directory, "public.pem");
const workerId = await setting("worker-id", randomUUID());
const password = await setting("login-password", randomBytes(24).toString("base64url"));

Object.assign(process.env, {
    ENV_NAME: "personal",
    COMPONENT_NAME: "all",
    PORT: "8085",
    BIND_HOST: "127.0.0.1",
    LOG_LEVEL: "info",
    EXCELSIOR_BUILD_PATH: excelsiorBuild,
    ENABLE_LOCAL_AUTH: "true",
    IDENTITY_MANAGER_TYPE: "local",
    ADMIN_USERNAME: "developer",
    ADMIN_PASSWORD: password,
    ADMIN_EMAIL: "developer@localhost",
    BASE_URL: `${origin}/workforce-api`,
    LOCAL_AUTH_LOGIN_URL: `${origin}/excelsior/login`,
    OAUTH2_CLIENT_ID: "workforce-engine",
    OAUTH2_CLIENT_SECRET: await setting("client-secret", randomBytes(32).toString("hex")),
    OAUTH2_ISSUER_URI: `${origin}/insecure`,
    OAUTH2_JWKS_URI: `${origin}/insecure/.well-known/jwks.json`,
    OAUTH2_AUDIENCE: "https://api/",
    SECRET_SERVICE_URI: origin,
    DB_CONNECTION_STRING: `sqlite:${join(directory, "workforce.sqlite")}`,
    GIT_REPOSITORIES_PATH: join(directory, "git"),
    BROKER_MODE: "in-memory",
    CACHE_MODE: "in-memory",
    ENCRYPTION_PRIVATE_KEY: join(directory, "private.pem"),
    ENCRYPTION_PUBLIC_KEY: publicKey,
    ENCRYPTION_KEY_PASSWORD: await setting("key-password", randomBytes(32).toString("hex")),
    WORKFORCE_ENGINE_PUBLIC_KEY: publicKey,
    WORKFORCE_API_PUBLIC_KEY: publicKey,
    STORAGE_API_PUBLIC_KEY: publicKey,
    SECRET_SERVICE_PUBLIC_KEY: publicKey,
});

const { ServerContext } = await import("../dist/context.js");
const { CodingAgentBroker, CodingAgentDb, CodingRunDb, FlowDb, OrgUserRelationDb, SubjectFactory, UserDb, WorkerDb, WorkRequestDb } = await import("workforce-core");

await new ServerContext(["all"]).init();

// The engine creates the owner from ADMIN_USERNAME on first start.
const owner = await UserDb.findOne({ where: { username: "developer" } });
const membership = owner && await OrgUserRelationDb.findOne({ where: { userId: owner.id, role: "admin" }, order: [["createdAt", "ASC"]] });
if (!owner || !membership) {
    throw new Error("The personal engine's owner or organization is missing.");
}
const orgId = membership.orgId;

if (!(await WorkerDb.findByPk(workerId))) {
    const worker = new WorkerDb({ id: workerId }).loadModel({
        id: workerId,
        orgId,
        name: "Development coordinator",
        description: "Coordinates work through the Codex CLI on the owner's machine.",
        type: "ai-worker",
        wipLimit: 2,
        variables: {
            model: "subscription-openai",
        },
    });
    await worker.save();
}

// The worker's turns run on the owner's machine, so it gets the first one registered.
const worker = await WorkerDb.findByPk(workerId);
const workerConfig = worker.toModel();
let machine = workerConfig.variables?.machine;
if (!machine) {
    const registered = await CodingAgentDb.findOne({ where: { orgId, userId: owner.id, pairingExpiresAt: null }, order: [["createdAt", "ASC"]] });
    if (registered) {
        machine = registered.id;
        worker.loadModel({ ...workerConfig, variables: { ...workerConfig.variables, machine } });
        await worker.save();
    }
}

const { flows } = YAML.parse(await readFile(flowsFile, "utf8"));
for (const config of flows) {
    if (await FlowDb.findOne({ where: { orgId, name: config.name } })) {
        continue;
    }
    config.orgId = orgId;
    for (const channel of config.channels ?? []) {
        // Only the owner may chat in the personal engine's channels.
        channel.variables = {
            ...channel.variables,
            oauth2_claims: JSON.stringify({ sub: { exact: owner.id } }),
        };
    }
    const flow = new FlowDb(config);
    await flow.loadModel(config);
    await flow.save();
}

const development = await FlowDb.findOne({ where: { orgId, name: "Workforce Development" } });
console.log(`Personal Excelsior: ${origin}/excelsior/`);
console.log("Username: developer");
console.log(`Password file: ${join(directory, "login-password")}`);
if (!machine) {
    console.log("Register this machine under Coding sessions in Excelsior, then restart the engine to run the Development coordinator on it.");
}
if (development) {
    // Pass this to workforce-agent start --auto-flow.
    console.log(`Workforce Development flow: ${development.id}`);
}

// When supervised, reload after a verified coding run changed the engine itself
// (scripts/publish-personal.mjs leaves a marker) and the engine is idle.
if (process.send) {
    let reloading = false;
    const maybeReload = async () => {
        if (reloading) {
            return;
        }
        let marker;
        try {
            marker = JSON.parse(await readFile(reloadMarker, "utf8"));
        } catch (error) {
            if (error.code !== "ENOENT") {
                console.error("Unable to read the reload marker:", error.message);
            }
            return;
        }
        const run = await CodingRunDb.findByPk(marker.id);
        if (run?.status !== "completed" || run.toModel().receipt?.commit !== marker.commit) {
            return;
        }
        if (await WorkRequestDb.count({ where: { status: ["queued", "in-progress"] } })) {
            return;
        }
        reloading = true;
        await unlink(reloadMarker);
        process.send("verified-update-ready");
    };
    const check = () => {
        maybeReload().catch((error) => console.error("Unable to check for a pending reload:", error.message));
    };
    (await CodingAgentBroker.runEvents()).subscribe(check);
    (await SubjectFactory.createSubject({ channel: SubjectFactory.TASK_EXECUTION_RESPONSE, mode: "in-memory" })).subscribe(check);
    check();
}
