import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect } from "chai";
import { randomUUID } from "crypto";
import express from "express";
import { Server } from "http";
import { AddressInfo } from "net";
import { Sequelize } from "sequelize-typescript";
import sinon from "sinon";
import { BrokerManager } from "../../../src/manager/broker_manager.js";
import { TASK_COMPLETE_FUNCTION_NAME } from "../../../src/objects/base/model.js";
import { WorkerSessionMcpRouter } from "../../../src/objects/worker/api.session_mcp.js";
import { WorkRequestDb } from "../../../src/objects/worker/db.work_request.js";
import { WorkerSessionDb } from "../../../src/objects/worker/db.worker_session.js";
import { MockWorker } from "../../../src/objects/worker/impl/mock/mock_worker.js";
import { WorkRequest, WorkResponse } from "../../../src/objects/worker/model.js";
import { WorkerSessionManager } from "../../../src/objects/worker/session_manager.js";
import { jsonStringify } from "../../../src/util/json.js";
import { FunctionDocument } from "../../../src/util/openapi.js";
import { createBasicFlow, createBasicTask, createBasicWorker, createOrg, createTaskExecution, newDb } from "../../helpers/db.js";

const lookup: FunctionDocument = {
    name: "lookup_order",
    description: "Looks up an order.",
    parameters: {
        type: "object",
        properties: {
            order: {
                type: "string",
            },
        },
        required: ["order"],
    },
};

const completion: FunctionDocument = {
    name: TASK_COMPLETE_FUNCTION_NAME,
    description: "Completes the task.",
    parameters: {
        type: "object",
        properties: {
            message: {
                type: "string",
            },
        },
        required: ["message"],
    },
};

describe("Worker session MCP endpoint", () => {
    let sequelize: Sequelize;
    let server: Server;
    let url: URL;
    let worker: MockWorker;
    let taskExecutionId: string;
    let clients: Client[];

    const connect = async (token: string): Promise<Client> => {
        const client = new Client({ name: "harness", version: "0.0.1" });
        await client.connect(new StreamableHTTPClientTransport(url, {
            requestInit: {
                headers: {
                    Authorization: `Bearer ${token}`,
                },
            },
        }));
        clients.push(client);
        return client;
    };

    const open = async () => WorkerSessionManager.open({
        orgId: worker.config.orgId,
        workerId: worker.config.id!,
        taskExecutionId,
        functions: await WorkerSessionManager.functionsFor(worker, (await WorkRequestDb.findOne({ where: { taskExecutionId } }))!.toModel()),
    });

    before(async () => {
        sequelize = newDb();
        const app = express();
        app.use("/worker-sessions/mcp", WorkerSessionMcpRouter);
        server = app.listen(0, "127.0.0.1");
        await new Promise((resolve) => server.once("listening", resolve));
        url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/worker-sessions/mcp`);
    });

    beforeEach(async () => {
        clients = [];
        await sequelize.sync({ force: true });
        await BrokerManager.reset({ mode: "in-memory" });
        const orgId = randomUUID();
        await createOrg(orgId);
        const flow = await createBasicFlow(orgId);
        const task = await createBasicTask(orgId, flow.id);
        const execution = await createTaskExecution(orgId, task.id);
        taskExecutionId = execution.id;
        const workerDb = await createBasicWorker(orgId);
        worker = new MockWorker(workerDb.toModel());
        await BrokerManager.workerBroker.register(worker);
        const request: WorkRequest = {
            workerId: workerDb.id,
            taskId: task.id,
            taskExecutionId,
            timestamp: Date.now(),
            completionFunction: completion,
            input: {
                prompt: "Check the order",
            },
        };
        await WorkRequestDb.create({
            workerId: workerDb.id,
            taskExecutionId,
            status: "queued",
            request: jsonStringify(request),
            toolSchemas: jsonStringify({ [randomUUID()]: [lookup] }),
        });
    });

    afterEach(async () => {
        sinon.restore();
        await Promise.all(clients.map((client) => client.close()));
    });

    after(async () => {
        await new Promise((resolve) => server.close(resolve));
        await sequelize.close();
    });

    it("opens a session with the task's fixed function list and stores only the token's digest", async () => {
        const { session, token } = await open();
        expect(session.toModel().functions.map((f) => f.name)).to.deep.equal([TASK_COMPLETE_FUNCTION_NAME, "lookup_order"]);
        expect(session.tokenDigest).to.not.equal(token);
        expect((await WorkerSessionManager.findByToken(token))?.id).to.equal(session.id);
    });

    it("refuses requests without a live session token", async () => {
        const { token } = await open();
        const initialize = {
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "harness", version: "0.0.1" } },
        };
        const post = (authorization?: string) => fetch(url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Accept: "application/json, text/event-stream",
                ...(authorization ? { Authorization: authorization } : {}),
            },
            body: JSON.stringify(initialize),
        });
        expect((await post()).status).to.equal(401);
        expect((await post(`Bearer ${"x".repeat(43)}`)).status).to.equal(401);
        expect((await post(`Bearer ${token}`)).status).to.equal(200);

        await WorkerSessionManager.close(taskExecutionId);
        expect((await post(`Bearer ${token}`)).status).to.equal(401);
    });

    it("lists the session's functions as MCP tools", async () => {
        const { token } = await open();
        const client = await connect(token);
        const { tools } = await client.listTools();
        expect(tools.map((tool) => tool.name)).to.deep.equal([TASK_COMPLETE_FUNCTION_NAME, "lookup_order"]);
        expect(tools[1].inputSchema).to.deep.equal({ type: "object", properties: { order: { type: "string" } }, required: ["order"] });
    });

    it("runs a call on the worker as an AI worker's function call would run", async () => {
        const { token } = await open();
        const toolCalls = sinon.stub(worker, "toolCalls").callsFake(async (calls, chatSession) => {
            calls[0].result = `order ${calls[0].arguments.order as string} shipped`;
            return { id: "m", sessionId: chatSession.id, role: "tool", timestamp: Date.now(), toolCalls: calls };
        });
        const client = await connect(token);
        const result = await client.callTool({ name: "lookup_order", arguments: { order: "42" } });
        expect(result.isError).to.equal(false);
        expect(result.content).to.deep.equal([{ type: "text", text: "order 42 shipped" }]);
        expect(toolCalls.firstCall.args[0][0]).to.include({ name: "lookup_order" });
        expect(toolCalls.firstCall.args[2].taskExecutionId).to.equal(taskExecutionId);
    });

    it("refuses functions that are not the task's", async () => {
        const { token } = await open();
        const toolCalls = sinon.spy(worker, "toolCalls");
        const client = await connect(token);
        const result = await client.callTool({ name: "delete_everything", arguments: {} });
        expect(result.isError).to.equal(true);
        expect(result.content).to.deep.equal([{ type: "text", text: "\"delete_everything\" is not one of this task's functions." }]);
        expect(toolCalls.called).to.equal(false);
    });

    it("completes the task with the completion function's arguments and closes the session", async () => {
        const { token } = await open();
        const responses: WorkResponse[] = [];
        sinon.stub(worker, "handleWorkResponse").callsFake((response: WorkResponse) => {
            responses.push(response);
        });
        const client = await connect(token);
        const result = await client.callTool({ name: TASK_COMPLETE_FUNCTION_NAME, arguments: { message: "Order 42 shipped" } });
        expect(result.isError).to.equal(false);
        expect(responses).to.have.length(1);
        expect(responses[0].taskExecutionId).to.equal(taskExecutionId);
        expect(responses[0].output).to.deep.include({ name: TASK_COMPLETE_FUNCTION_NAME, arguments: { message: "Order 42 shipped" } });
        expect((await WorkerSessionDb.findOne({ where: { taskExecutionId } }))?.status).to.equal("closed");
        expect(await WorkerSessionManager.findByToken(token)).to.equal(null);
    });

    it("reports a call no engine answers in time", async () => {
        const { session } = await open();
        await BrokerManager.workerBroker.remove(worker.config.id!);
        const result = await WorkerSessionManager.call(session, "lookup_order", { order: "42" }, 50);
        expect(result).to.include({ success: false, text: "\"lookup_order\" did not finish in time." });
    });
});
