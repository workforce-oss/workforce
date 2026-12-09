import { expect } from "chai";
import { randomUUID } from "crypto";
import { setupServer } from "msw/node";
import { Sequelize } from "sequelize-typescript";
import { Logger } from "../../../src/logging/logger.js";
import { BrokerManager } from "../../../src/manager/broker_manager.js";
import { CredentialHelper } from "../../../src/objects/credential/helper.js";
import { SecretReferenceHelper } from "../../../src/objects/credential/secret_reference_helper.js";
import { FlowDb } from "../../../src/objects/flow/db.js";
import { Tool } from "../../../src/objects/tool/base.js";
import { ToolBroker } from "../../../src/objects/tool/broker.js";
import { ToolConfig, ToolRequest, ToolResponse } from "../../../src/objects/tool/model.js";
import { createBasicFlow, createBasicTask, createBasicTool, createOrg, createTaskExecution, newDb } from "../../helpers/db.js";
import { issuerHandlers } from "../../helpers/jwt.js";
import { configureSecretService, secretServiceHandlers } from "../../helpers/secrets.js";

// Answers with the arguments it received, as a tool that echoes its input would.
class EchoTool extends Tool<ToolConfig> {
    logger = Logger.getInstance("EchoTool");
    received?: Record<string, unknown>;

    execute(request: ToolRequest): Promise<ToolResponse> {
        this.received = request.toolCall.arguments;
        return Promise.resolve({
            toolId: this.config.id!,
            requestId: request.requestId,
            taskExecutionId: request.taskExecutionId,
            timestamp: Date.now(),
            success: true,
            machine_message: `Connected with ${String(request.toolCall.arguments.key)}`,
        });
    }

    initSession(): Promise<void> {
        return Promise.resolve();
    }

    getTaskOutput(): Promise<string | undefined> {
        return Promise.resolve(undefined);
    }

    workCompleteCallback(): Promise<void> {
        return Promise.resolve();
    }

    destroy(): Promise<void> {
        return Promise.resolve();
    }

    validateObject(): boolean {
        return true;
    }
}

describe("Secret references", () => {
    const server = setupServer(...issuerHandlers, ...secretServiceHandlers());
    let sequelize: Sequelize;
    let orgId: string;
    let flow: FlowDb;

    before(async () => {
        server.listen({ onUnhandledRequest: "bypass" });
        await configureSecretService();
        sequelize = newDb();
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        orgId = randomUUID();
        await createOrg(orgId);
        flow = await createBasicFlow(orgId);
    });

    after(async () => {
        server.close();
        await sequelize.close();
    });

    const store = (value: string) => SecretReferenceHelper.instance.store({ orgId, flowId: flow.id, label: "API key", value });

    describe("SecretReferenceHelper", () => {
        it("stores a value in the secret manager and resolves its reference within the flow", async () => {
            const reference = await store("s3cret-value");
            expect(reference).to.match(/^\{\{secret:[0-9a-f-]{36}\}\}$/);

            const { value, resolved } = await SecretReferenceHelper.instance.resolve({ header: `Bearer ${reference}`, list: [reference] }, { orgId, flowId: flow.id });
            expect(value).to.deep.equal({ header: "Bearer s3cret-value", list: ["s3cret-value"] });
            expect(resolved.get(reference)).to.equal("s3cret-value");
        });

        it("does not resolve a reference for another flow", async () => {
            const reference = await store("s3cret-value");
            const other = await new FlowDb().loadModel({ orgId, name: "other-flow", description: "", status: "active" });
            await other.save();

            let error: Error | undefined;
            await SecretReferenceHelper.instance.resolve(reference, { orgId, flowId: other.id }).catch((e: Error) => {
                error = e;
            });
            expect(error?.message).to.equal(`Secret reference ${reference} is not available in this workflow.`);
        });

        it("masks resolved values in output", async () => {
            const reference = await store("s3cret-value");
            const { resolved } = await SecretReferenceHelper.instance.resolve(reference, { orgId, flowId: flow.id });
            expect(SecretReferenceHelper.instance.mask({ log: "sent s3cret-value twice: s3cret-value" }, resolved))
                .to.deep.equal({ log: `sent ${reference} twice: ${reference}` });
        });
    });

    describe("ToolBroker", () => {
        // Tool requests are recorded against the tool and the task execution.
        const echoTool = async (flowId: string) => {
            const toolDb = await createBasicTool(orgId, flowId);
            const task = await createBasicTask(orgId, flowId);
            const execution = await createTaskExecution(orgId, task.id);
            const tool = new EchoTool({ id: toolDb.id, orgId, flowId, name: "echo", description: "", type: "mock-tool" }, () => undefined);
            return { tool, taskExecutionId: execution.id };
        };

        it("gives the tool the secret and shows the worker only the reference", async () => {
            const reference = await store("s3cret-value");
            const broker = new ToolBroker({ mode: "in-memory" });
            const { tool, taskExecutionId } = await echoTool(flow.id);
            await broker.register(tool);

            const response = await broker.execute({
                toolId: tool.config.id!,
                requestId: randomUUID(),
                taskExecutionId,
                workerId: "worker",
                timestamp: Date.now(),
                toolCall: {
                    name: "connect",
                    arguments: {
                        key: reference,
                    },
                },
            });

            expect(tool.received).to.deep.equal({ key: "s3cret-value" });
            expect(response.success).to.equal(true);
            expect(response.machine_message).to.equal(`Connected with ${reference}`);
            await broker.destroy();
        });

        it("refuses a reference from another flow without running the tool", async () => {
            const reference = await store("s3cret-value");
            const other = await new FlowDb().loadModel({ orgId, name: "other-flow", description: "", status: "active" });
            await other.save();
            const broker = new ToolBroker({ mode: "in-memory" });
            const { tool, taskExecutionId } = await echoTool(other.id);
            await broker.register(tool);

            const response = await broker.execute({
                toolId: tool.config.id!,
                requestId: randomUUID(),
                taskExecutionId,
                workerId: "worker",
                timestamp: Date.now(),
                toolCall: {
                    name: "connect",
                    arguments: {
                        key: reference,
                    },
                },
            });

            expect(response.success).to.equal(false);
            expect(tool.received).to.equal(undefined);
            await broker.destroy();
        });
    });

    describe("object variables", () => {
        it("resolves references when the engine loads an object", async () => {
            const reference = await store("s3cret-value");
            await BrokerManager.reset({ mode: "in-memory" });
            const config: ToolConfig = {
                id: randomUUID(),
                orgId,
                flowId: flow.id,
                name: "message-tool",
                description: "",
                type: "message-channel-tool",
                variables: {
                    purpose: `Token ${reference}`,
                },
            };
            await BrokerManager.toolBroker.syncObject(config);

            expect(BrokerManager.toolBroker.getObject(config.id!)?.config.variables?.purpose).to.equal("Token s3cret-value");
            expect(config.variables?.purpose).to.equal(`Token ${reference}`);
        });
    });

    describe("CredentialHelper", () => {
        it("saves resolved references as a credential", async () => {
            const reference = await store("xoxb-token");
            const { value } = await SecretReferenceHelper.instance.resolve({ bot_token: reference }, { orgId, flowId: flow.id });
            const db = await CredentialHelper.instance.saveCredential({ orgId, name: "slack", description: "", type: "slack-channel", variables: value });

            expect(await CredentialHelper.instance.getSecret(db.id)).to.deep.equal({ bot_token: "xoxb-token" });
        });
    });
});
