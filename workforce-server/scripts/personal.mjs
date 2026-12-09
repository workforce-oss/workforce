import { randomBytes, randomUUID } from "node:crypto";
import { access, chmod, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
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

const managementId = await setting("management-flow-id", randomUUID());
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
    WORKFORCE_MANAGEMENT_FLOW_ID: managementId,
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
const { FlowDb, OrgUserRelationDb, UserDb, WorkerDb, TaskDb, ToolDb, ChannelDb, InboxEntryDb, TaskExecutionUserDb, WorkRequestDb } = await import("workforce-core");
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
if (!(await FlowDb.findByPk(managementId))) {
    const name = "Workflow Management";
    const tool = "Workflow controls";
    const config = { id: managementId, orgId, name, description: "Build and manage personal workflows in Excelsior.", status: "active",
        channels: [{ name, type: "native-channel", description: "Workflow design and management",
            variables: { channel_name: "workforce-management", anonymous_access: false } }],
        tools: [{ name: tool, channel: name, type: "workflow-management-tool", description: "List, inspect, create and change the status of workflows." }],
        tasks: [{ name: "Manage workflows", type: "simple-task", description: "Help the owner build and operate workflows.",
            inputs: { message: name }, triggers: [name], outputs: [name], defaultChannel: name, tools: [{ name: tool }],
            variables: { prompt_template: "{{message}}", system_message_template: "Help the owner design and manage Workforce workflows. Use list_workflows and inspect_workflow for real workspace state. For a new workflow, work out the goal and steps with the owner and use create_workflow_draft when requested. Use set_workflow_status for an explicit activation or deactivation request. Only report changes the tools have confirmed. For repository coding, direct the owner to Workforce Development. Use complete_task to post your answer." } }],
    };
    const manager = new FlowDb(config);
    await manager.loadModel(config);
    await manager.save();
}
const flowId = await setting("development-flow-id", randomUUID());
const manualCoordinatorPrompt = "Help the owner develop Workforce. Answer questions in the channel. When the request requires repository work, use request_coding_task once with the goal and acceptance criteria. Tell the owner to open the resulting card in Excelsior. Wait for their result before claiming the work is done.";
const coordinatorPrompt = "Help the owner develop Workforce. Answer questions in the channel. For repository work call run_coding_task once with the complete brief and acceptance criteria. It waits for the agent. Once it returns, use complete_task to post the result or failure in the channel. Do not retry failed or interrupted work without the owner's request.";
if (!(await FlowDb.findByPk(flowId))) {
    const name = "Workforce Development";
    const tool = "Workforce Agent";
    const config = { id: flowId, orgId, name, description: "Develop Workforce from Excelsior.", status: "active",
        channels: [{ name, type: "native-channel", description: "Development requests and results",
            variables: { channel_name: "workforce-development", anonymous_access: false } }],
        tools: [{ name: tool, channel: name, type: "workforce-agent-tool", description: "Run a coding task on the registered machine.", variables: {build_profile: "workforce-development"} }],
        tasks: [{ name: "Coordinate development", type: "simple-task", description: "Coordinate the requested development work.",
            inputs: { message: name }, triggers: [name], outputs: [name], defaultChannel: name, tools: [{ name: tool }],
            variables: { prompt_template: "{{message}}", system_message_template: coordinatorPrompt } }],
    };
    const flow = new FlowDb(config);
    await flow.loadModel(config);
    await flow.save();
}
const developmentTool = await ToolDb.findOne({where: {flowId, orgId, type: "workforce-agent-tool", name: "Workforce Agent"}});
if (developmentTool) {
    const config = developmentTool.toModel();
    if (config.variables?.build_profile === undefined) {
        config.variables = {...config.variables, build_profile: "workforce-development"};
        developmentTool.loadModel(config);
        await developmentTool.save();
    }
}
// Upgrade only the original seeded coordinator. Preserve user-edited instructions.
const coordinator = await TaskDb.findOne({ where: { flowId, name: "Coordinate development" } });
if (coordinator?.toModel().variables?.system_message_template === manualCoordinatorPrompt) {
    const config = coordinator.toModel();
    config.variables.system_message_template = coordinatorPrompt;
    const channels = await ChannelDb.findAll({ where: { flowId, type: "native-channel" } });
    const open = await InboxEntryDb.findAll({ where: { channelId: channels.map(c => c.id), status: "open", "state.kind": "coding" } });
    for (const row of open) {
        const execution = row.sourceKey?.split("/");
        if (execution?.[0] !== "task") continue;
        const participants = await TaskExecutionUserDb.findAll({ where: { taskExecutionId: execution[1] } });
        if (participants.length === 1 && participants[0].userId === user.id) {
            await InboxEntryDb.update({ status: "waiting-for-agent", state: { ...row.state, ownerId: user.id, taskExecutionId: execution[1] } },
                { where: { id: row.id, status: "open" } });
        }
    }
    coordinator.loadModel(config);
    await coordinator.save();
}
console.log(`Personal Excelsior: ${origin}/excelsior/\nUsername: developer\nPassword file: ${join(directory, "login-password")}`);

// Only the supervised personal server reloads itself. Wait for the coordinator
// to finish posting its answer and for other running work to drain.
if (process.send) {
    const marker = join(directory, "pending-engine-reload");
    let checking = false;
    const timer = setInterval(async () => {
        if (checking) return;
        checking = true;
        try {
            const {id, commit} = JSON.parse(await readFile(marker, "utf8"));
            const card = await InboxEntryDb.findByPk(id);
            if (card?.status !== "completed" || card.state?.verification?.commit !== commit) return;
            const origin = await WorkRequestDb.findOne({where: {taskExecutionId: card.state.taskExecutionId}});
            if (!origin || !["complete","error"].includes(origin.status)) return;
            if (await WorkRequestDb.count({where: {status: ["queued","in-progress"]}})) return;
            // A newer publish may have superseded this request while the DB was read.
            if (JSON.parse(await readFile(marker, "utf8")).commit !== commit) return;
            await unlink(marker);
            clearInterval(timer);
            process.send("verified-update-ready");
        } catch (e) {
            if (e.code !== "ENOENT") console.error("Unable to check personal engine reload:", e.message);
        } finally { checking = false; }
    }, 2000);
    timer.unref();
}
