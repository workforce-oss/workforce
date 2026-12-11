import { expect } from "chai";
import { randomUUID } from "crypto";
import { BehaviorSubject, Subscription } from "rxjs";
import { Sequelize } from "sequelize-typescript";
import { CodingAgentBroker } from "../../../src/coding_agent/broker.js";
import { CodingAgentDb } from "../../../src/coding_agent/db.coding_agent.js";
import { TaskWorkspaceDb } from "../../../src/coding_agent/db.task_workspace.js";
import { CodingAgentSessionCommand, CodingAgentSessionEvent } from "../../../src/coding_agent/model.js";
import { CodingAgentRelay } from "../../../src/coding_agent/relay.js";
import { UserDb } from "../../../src/identity/db.user.js";
import { BrokerManager } from "../../../src/manager/broker_manager.js";
import { TASK_COMPLETE_FUNCTION_NAME } from "../../../src/objects/base/model.js";
import { TaskExecutionUserDb } from "../../../src/objects/task/db.task_execution_users.js";
import { WorkerSessionDb } from "../../../src/objects/worker/db.worker_session.js";
import { HarnessSessionService } from "../../../src/objects/worker/impl/ai/harness_session_service.js";
import { ChatMessage, ChatSession, WorkerConfig } from "../../../src/objects/worker/model.js";
import { WorkerSessionManager } from "../../../src/objects/worker/session_manager.js";
import { FunctionDocument } from "../../../src/util/openapi.js";
import { createBasicFlow, createBasicTask, createBasicWorker, createOrg, createTaskExecution, createUser, newDb } from "../../helpers/db.js";

const completion: FunctionDocument = {
    name: TASK_COMPLETE_FUNCTION_NAME,
    description: "Completes the task.",
    parameters: { type: "object", properties: {} },
};

describe("Harness session AI service", () => {
    let sequelize: Sequelize;
    let orgId: string;
    let ownerId: string;
    let machine: CodingAgentDb;
    let config: WorkerConfig;
    let chatSession: ChatSession;
    let commands: CodingAgentSessionCommand[];
    // What the stand-in machine does with each command; it answers through the relay's event subject.
    let machineBehavior: (command: CodingAgentSessionCommand, emit: (event: CodingAgentSessionEvent) => void) => void;
    const subscriptions: Subscription[] = [];

    const message = (role: ChatMessage["role"], text: string): ChatMessage => ({
        id: randomUUID(),
        sessionId: chatSession.id,
        role,
        text,
        timestamp: Date.now(),
    });

    const service = () => new HarnessSessionService(config, "claude");
    const prompts = () => commands.filter((c) => c.type === "session-prompt").map((c) => c.type === "session-prompt" && c.text);
    const answersEcho = (command: CodingAgentSessionCommand, emit: (event: CodingAgentSessionEvent) => void) => {
        if (command.type === "session-open") {
            emit({ type: "session-opened", sessionId: command.sessionId, harnessSessionId: "harness-1" });
        } else if (command.type === "session-prompt") {
            emit({ type: "session-text", sessionId: command.sessionId, promptId: command.promptId, text: "Working on " });
            emit({ type: "session-text", sessionId: command.sessionId, promptId: command.promptId, text: "it." });
            emit({ type: "session-turn-ended", sessionId: command.sessionId, promptId: command.promptId, stopReason: "end_turn" });
        }
    };

    before(() => {
        sequelize = newDb();
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        await BrokerManager.reset({ mode: "in-memory" });
        orgId = randomUUID();
        ownerId = randomUUID();
        await createOrg(orgId);
        await createUser(ownerId, orgId);
        machine = await CodingAgentDb.create({ orgId, userId: ownerId, name: "Laptop", secretDigest: randomUUID(), connectionId: randomUUID(), lastSeenAt: new Date() });
        const flow = await createBasicFlow(orgId);
        const task = await createBasicTask(orgId, flow.id);
        const execution = await createTaskExecution(orgId, task.id);
        await TaskExecutionUserDb.destroy({ where: { taskExecutionId: execution.id } });
        await TaskExecutionUserDb.create({ taskExecutionId: execution.id, userId: ownerId });
        const worker = await createBasicWorker(orgId);
        config = { ...worker.toModel(), type: "ai-worker", variables: { model: "subscription-anthropic", machine: machine.id } };
        chatSession = { id: randomUUID(), taskExecutionId: execution.id, channelId: randomUUID(), messages: [] };
        chatSession.messages.push(message("system", "Be brief."), message("user", "Summarize the plan"));

        commands = [];
        machineBehavior = answersEcho;
        // The machine answers through the relay, in order, after a round trip.
        let relayed = Promise.resolve();
        subscriptions.push((await CodingAgentBroker.sessionCommands("in-memory")).subscribe((command) => {
            commands.push(command);
            setTimeout(() => machineBehavior(command, (event) => {
                relayed = relayed.then(() => CodingAgentRelay.handleSessionEvent(machine, event)).then(() => undefined, () => undefined);
            }), 5);
        }));
    });

    afterEach(() => {
        subscriptions.splice(0).forEach((subscription) => subscription.unsubscribe());
    });

    after(async () => {
        await sequelize.close();
    });

    it("opens a session on the worker's machine and sends the instructions and task first", async () => {
        const reply = await service().inference({ chatSession, functions: [completion] });
        expect(reply).to.include({ role: "worker", text: "Working on it.", done: true });
        expect(commands.map((c) => c.type)).to.deep.equal(["session-open", "session-prompt"]);
        expect(commands[0]).to.include({ agentId: machine.id, harness: "claude" });
        const [first] = prompts();
        expect(first).to.contain("MCP server named \"workforce\"");
        expect(first).to.contain(`call its ${TASK_COMPLETE_FUNCTION_NAME} tool`);
        expect(first).to.contain("without writing a reply first");
        expect(first).to.contain("Only the text after your last tool call in a turn is posted.");
        expect(first).to.contain("Instructions:\nBe brief.");
        expect(first).to.contain("Task:\nSummarize the plan");
        const session = await WorkerSessionDb.findOne({ where: { taskExecutionId: chatSession.taskExecutionId } });
        expect(session?.toModel()).to.deep.include({ agentId: machine.id, harness: "claude", harnessSessionId: "harness-1", functions: [completion] });
    });

    it("tells the harness about the task's worktree, when a coding tool made one", async () => {
        await TaskWorkspaceDb.create({ orgId, taskExecutionId: chatSession.taskExecutionId, agentId: machine.id, repository: "github.com/acme/app", baseBranch: "main", status: "open", path: "/w" });
        await service().inference({ chatSession, functions: [completion] });
        const [first] = prompts();
        expect(first).to.contain("own worktree of github.com/acme/app, checked out from main");
        expect(first).to.contain("only with the commit_and_push function");
        expect(commands[0]).to.have.property("workspaceId");
    });

    it("sends later turns only the messages since the worker's last reply", async () => {
        await service().inference({ chatSession, functions: [completion] });
        chatSession.messages.push(message("worker", "Working on it."), message("user", "Shorter, please"), message("user", "And in French"));
        const reply = await service().inference({ chatSession, functions: [completion] });
        expect(reply.text).to.equal("Working on it.");
        expect(commands.map((c) => c.type)).to.deep.equal(["session-open", "session-prompt", "session-prompt"]);
        expect(prompts()[1]).to.equal("Shorter, please\n\nAnd in French");
    });

    it("does not prompt the harness when nothing new arrived", async () => {
        await service().inference({ chatSession, functions: [completion] });
        chatSession.messages.push(message("worker", "Working on it."));
        const reply = await service().inference({ chatSession, functions: [completion] });
        expect(reply.cancelled).to.equal(true);
        expect(prompts()).to.have.length(1);
    });

    it("returns no reply once the harness completed the task during the turn", async () => {
        machineBehavior = (command, emit) => {
            if (command.type === "session-prompt") {
                // The harness called the completion function through MCP, which closes the session;
                // the machine then stops the harness, so the turn never reports its end.
                emit({ type: "session-text", sessionId: command.sessionId, promptId: command.promptId, text: "Done." });
                WorkerSessionManager.close(chatSession.taskExecutionId).catch(() => undefined);
                return;
            }
            answersEcho(command, emit);
        };
        const reply = await service().inference({ chatSession, functions: [completion] });
        expect(reply.cancelled).to.equal(true);
    });

    it("reports a session the machine could not open", async () => {
        machineBehavior = (command, emit) => {
            emit({ type: "session-failed", sessionId: command.sessionId, message: "Install claude-agent-acp on this machine and add it to PATH." });
        };
        const error = await service().inference({ chatSession, functions: [completion] }).then(() => undefined, (e: Error) => e);
        expect(error?.message).to.equal("Install claude-agent-acp on this machine and add it to PATH.");
    });

    it("cancels the harness's turn when the task is cancelled", async () => {
        const cancel = new BehaviorSubject(false);
        machineBehavior = (command, emit) => {
            if (command.type === "session-prompt") {
                cancel.next(true);
                return;
            }
            answersEcho(command, emit);
        };
        const reply = await service().inference({ chatSession, functions: [completion], cancel });
        expect(reply.cancelled).to.equal(true);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(commands.map((c) => c.type)).to.deep.equal(["session-open", "session-prompt", "session-cancel"]);
    });

    it("serves only tasks of the machine's owner", async () => {
        const teammate = randomUUID();
        await UserDb.create({ id: teammate, username: "teammate", email: "teammate@example.com", firstName: "t", lastName: "m" });
        await TaskExecutionUserDb.create({ taskExecutionId: chatSession.taskExecutionId, userId: teammate });
        const error = await service().inference({ chatSession, functions: [completion] }).then(() => undefined, (e: Error) => e);
        expect(error?.message).to.match(/owner of its machine/);
        expect(commands).to.deep.equal([]);
    });

    it("sends the open and the message again when an offline machine reconnects", async () => {
        let online = false;
        machineBehavior = (command, emit) => {
            if (online) {
                answersEcho(command, emit);
            }
        };
        const reply = service().inference({ chatSession, functions: [completion] });
        await new Promise((resolve) => setTimeout(resolve, 50));
        const session = (await WorkerSessionDb.findOne({ where: { taskExecutionId: chatSession.taskExecutionId } }))!;
        expect(session.harnessSessionId ?? null).to.equal(null);

        online = true;
        await CodingAgentRelay.resumeSessions(machine, []);
        expect((await reply).text).to.equal("Working on it.");
        expect((await WorkerSessionDb.findByPk(session.id))?.toModel().pendingPrompt).to.equal(undefined);
    });

    it("sends a message lost while the machine was disconnected when it reconnects", async () => {
        await service().inference({ chatSession, functions: [completion] });
        let online = false;
        machineBehavior = (command, emit) => {
            if (online) {
                answersEcho(command, emit);
            }
        };
        chatSession.messages.push(message("worker", "Working on it."), message("user", "Are you done?"));
        const reply = service().inference({ chatSession, functions: [completion] });
        await new Promise((resolve) => setTimeout(resolve, 50));
        const session = (await WorkerSessionDb.findOne({ where: { taskExecutionId: chatSession.taskExecutionId } }))!;
        expect(session.toModel().pendingPrompt?.text).to.equal("Are you done?");

        online = true;
        await CodingAgentRelay.resumeSessions(machine, [session.id]);
        expect((await reply).text).to.equal("Working on it.");
        const prompts = commands.filter((c) => c.type === "session-prompt");
        expect(prompts).to.have.length(3);
        expect(prompts[1]).to.deep.equal(prompts[2]);
        expect(commands.filter((c) => c.type === "session-open")).to.have.length(1);
    });

    it("keeps the message pending until the turn ends, and resends only that", async () => {
        await service().inference({ chatSession, functions: [completion] });
        const session = (await WorkerSessionDb.findOne({ where: { taskExecutionId: chatSession.taskExecutionId } }))!;
        expect(session.toModel().pendingPrompt).to.equal(undefined);
        const before = commands.length;
        await CodingAgentRelay.resumeSessions(machine, [session.id]);
        expect(commands.length).to.equal(before);
    });

    it("streams the Workforce functions the harness calls as the turn runs, and replies with the text after the last call", async () => {
        machineBehavior = (command, emit) => {
            if (command.type === "session-prompt") {
                emit({ type: "session-text", sessionId: command.sessionId, promptId: command.promptId, text: "Checking. " });
                emit({ type: "session-tool", sessionId: command.sessionId, promptId: command.promptId, toolCallId: "t0", title: "Guardian Review", status: "in_progress" });
                emit({ type: "session-text", sessionId: command.sessionId, promptId: command.promptId, text: "Pushing now. " });
                emit({ type: "session-tool", sessionId: command.sessionId, promptId: command.promptId, toolCallId: "t1", title: "workforce: commit_and_push", status: "in_progress" });
                emit({ type: "session-tool", sessionId: command.sessionId, promptId: command.promptId, toolCallId: "t1", title: "", status: "completed" });
                setTimeout(() => {
                    emit({ type: "session-text", sessionId: command.sessionId, promptId: command.promptId, text: "All set." });
                    emit({ type: "session-turn-ended", sessionId: command.sessionId, promptId: command.promptId, stopReason: "end_turn" });
                }, 400);
                return;
            }
            answersEcho(command, emit);
        };
        const parts: ChatMessage[] = [];
        const reply = await service().inference({
            chatSession,
            functions: [completion],
            intermediateMessageCallback: async (part) => {
                parts.push(part);
            },
        });
        expect(parts.map((part) => part.text)).to.deep.equal(["_workforce: commit_and_push…_\n\n"]);
        expect(parts.every((part) => part.done === false && part.channelMessageId === reply.channelMessageId)).to.equal(true);
        expect(reply).to.include({ text: "All set.", done: true });
    });

    it("drops the text the harness writes before completing the task", async () => {
        machineBehavior = (command, emit) => {
            if (command.type === "session-prompt") {
                emit({ type: "session-text", sessionId: command.sessionId, promptId: command.promptId, text: "I'll close the task." });
                emit({ type: "session-tool", sessionId: command.sessionId, promptId: command.promptId, toolCallId: "t1", title: `workforce: ${TASK_COMPLETE_FUNCTION_NAME}`, status: "pending" });
                setTimeout(() => {
                    WorkerSessionManager.close(chatSession.taskExecutionId).catch(() => undefined);
                }, 300);
                return;
            }
            answersEcho(command, emit);
        };
        const parts: ChatMessage[] = [];
        const reply = await service().inference({ chatSession, functions: [completion], intermediateMessageCallback: async (part) => { parts.push(part); } });
        expect(parts).to.have.length(0);
        expect(reply.cancelled).to.equal(true);
    });

    it("finishes a streamed reply when the harness completes the task later in the turn", async () => {
        machineBehavior = (command, emit) => {
            if (command.type === "session-prompt") {
                emit({ type: "session-text", sessionId: command.sessionId, promptId: command.promptId, text: "Checking. " });
                emit({ type: "session-tool", sessionId: command.sessionId, promptId: command.promptId, toolCallId: "t1", title: "workforce: commit_and_push", status: "in_progress" });
                emit({ type: "session-text", sessionId: command.sessionId, promptId: command.promptId, text: "Done, closing." });
                emit({ type: "session-tool", sessionId: command.sessionId, promptId: command.promptId, toolCallId: "t2", title: `workforce: ${TASK_COMPLETE_FUNCTION_NAME}`, status: "pending" });
                setTimeout(() => {
                    WorkerSessionManager.close(chatSession.taskExecutionId).catch(() => undefined);
                }, 300);
                return;
            }
            answersEcho(command, emit);
        };
        const parts: ChatMessage[] = [];
        const reply = await service().inference({ chatSession, functions: [completion], intermediateMessageCallback: async (part) => { parts.push(part); } });
        expect(parts.map((part) => part.text)).to.deep.equal(["_workforce: commit_and_push…_\n\n"]);
        expect(reply).to.include({ text: "_workforce: commit_and_push…_", done: true });
        expect(reply.cancelled).to.equal(undefined);
    });
});
