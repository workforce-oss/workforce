import { randomBytes, randomUUID } from "node:crypto";
import { access, chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

process.umask(0o077);
const directory = join(homedir(), ".workforce", "personal");
const ui = fileURLToPath(new URL("../../excelsior/build/", import.meta.url));
await access(join(ui, "index.html"));
await mkdir(directory, { recursive: true, mode: 0o700 });
await chmod(directory, 0o700);

async function setting(name, initial) {
    const path = join(directory, name);
    try {
        await writeFile(path, initial + "\n", { flag: "wx", mode: 0o600 });
    } catch (error) {
        if (error.code !== "EEXIST") throw error;
    }
    return (await readFile(path, "utf8")).trim();
}

const origin = "http://127.0.0.1:8085";
const publicKey = join(directory, "public.pem");
const workerId = await setting("worker-id", randomUUID());
const password = await setting("login-password", randomBytes(24).toString("base64url"));
const ownerFile = join(directory, "owner-id");
let owner = "initializing";
try { owner = (await readFile(ownerFile, "utf8")).trim(); }
catch (error) { if (error.code !== "ENOENT") throw error; }

process.env.PATH = join(directory, "agent", "bin") + delimiter + process.env.PATH;
Object.assign(process.env, {
    ENV_NAME: "personal", COMPONENT_NAME: "all", PORT: "8085", LOG_LEVEL: "info",
    ENABLE_LOCAL_AUTH: "true", IDENTITY_MANAGER_TYPE: "local",
    ADMIN_USERNAME: "developer", ADMIN_PASSWORD: password, ADMIN_EMAIL: "developer@localhost",
    BASE_URL: origin + "/workforce-api", LOCAL_AUTH_LOGIN_URL: origin + "/excelsior/login",
    OAUTH2_CLIENT_ID: "workforce-engine", OAUTH2_CLIENT_SECRET: await setting("client-secret", randomBytes(32).toString("hex")),
    OAUTH2_ISSUER_URI: origin + "/insecure", OAUTH2_JWKS_URI: origin + "/insecure/.well-known/jwks.json", OAUTH2_AUDIENCE: "https://api/",
    SECRET_SERVICE_URI: origin, DB_CONNECTION_STRING: "sqlite:" + join(directory, "workforce.sqlite"),
    BROKER_MODE: "in-memory", CACHE_MODE: "in-memory", ENCRYPTION_PRIVATE_KEY: join(directory, "private.pem"),
    ENCRYPTION_PUBLIC_KEY: publicKey, ENCRYPTION_KEY_PASSWORD: await setting("key-password", randomBytes(32).toString("hex")),
    WORKFORCE_ENGINE_PUBLIC_KEY: publicKey, WORKFORCE_API_PUBLIC_KEY: publicKey, STORAGE_API_PUBLIC_KEY: publicKey,
    SECRET_SERVICE_PUBLIC_KEY: publicKey, WORKFORCE_PERSONAL_WORKER_ID: workerId, WORKFORCE_PERSONAL_USER_ID: owner,
});

const { ServerContext } = await import("../dist/context.js");
const { FlowDb, OrgUserRelationDb, UserDb, WorkerDb } = await import("workforce-core");
const server = new ServerContext(["all"]);
await server.init(ui);
const user = await UserDb.findOne({ where: { username: "developer" } });
if (!user || (owner !== "initializing" && user.id !== owner)) throw new Error("Personal Workforce owner does not match its local database.");
process.env.WORKFORCE_PERSONAL_USER_ID = user.id;
if (owner === "initializing") await writeFile(ownerFile, user.id + "\n", { flag: "wx", mode: 0o600 });

// Seed once. Subsequent starts preserve edits made in Excelsior.
const membership = await OrgUserRelationDb.findOne({ where: { userId: user.id, role: "admin" }, order: [["createdAt", "ASC"]] });
if (!membership) throw new Error("Personal user's organization is missing.");
const orgId = membership.orgId;
if (!(await WorkerDb.findByPk(workerId))) {
    const worker = new WorkerDb({ id: workerId }).loadModel({ id: workerId, orgId, name: "Development coordinator",
        description: "Coordinates Workforce development through the local Codex CLI.", type: "ai-worker",
        wipLimit: 2, variables: { model: "subscription-openai" } });
    await worker.save();
}
const flowId = await setting("development-flow-id", randomUUID());
if (!(await FlowDb.findByPk(flowId))) {
    const name = "Workforce Development";
    const tool = "Workforce Agent";
    const config = { id: flowId, orgId, name, description: "Develop Workforce from Excelsior.", status: "active",
        channels: [{ name, type: "native-channel", description: "Development requests and results",
            variables: { channel_name: "workforce-development", anonymous_access: false } }],
        tools: [{ name: tool, channel: name, type: "workforce-agent-tool", description: "Run a coding task on the registered machine." }],
        tasks: [{ name: "Coordinate development", type: "simple-task", description: "Coordinate the requested development work.",
            inputs: { message: name }, triggers: [name], outputs: [name], defaultChannel: name, tools: [{ name: tool }],
            variables: { prompt_template: "{{message}}", system_message_template:
                "Help the owner develop Workforce. Answer questions in the channel. When the request requires repository work, use request_coding_task once with the goal and acceptance criteria. Tell the owner to open the resulting card in Excelsior. Wait for their result before claiming the work is done." } }],
    };
    const flow = new FlowDb(config);
    await flow.loadModel(config);
    await flow.save();
}
console.log(`Personal Excelsior: ${origin}/excelsior/\nUsername: developer\nPassword file: ${join(directory, "login-password")}`);
