import { expect } from "chai";
import { randomUUID } from "crypto";
import { Sequelize } from "sequelize-typescript";
import sinon from "sinon";
import { ToolBroker } from "../../../src/objects/tool/broker.js";
import { ToolStateDb } from "../../../src/objects/tool/db.state.js";
import { MockTool } from "../../../src/objects/tool/impl/mock/mock_tool.js";
import { createBasicFlow, createBasicTask, createBasicTool, createOrg, createTaskExecution, newDb } from "../../helpers/db.js";

describe("Tool Broker", () => {
    let sequelize: Sequelize;
    let broker: ToolBroker;
    let tool: MockTool;
    let taskExecutionId: string;

    before(() => {
        sequelize = newDb();
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        const orgId = randomUUID();
        await createOrg(orgId);
        const flow = await createBasicFlow(orgId);
        const task = await createBasicTask(orgId, flow.id);
        taskExecutionId = (await createTaskExecution(orgId, task.id)).id;
        broker = await ToolBroker.create({ mode: "in-memory" });
        tool = new MockTool((await createBasicTool(orgId, flow.id)).toModel(), () => undefined);
        await broker.register(tool);
    });

    afterEach(async () => {
        sinon.restore();
        await broker.destroy();
    });

    after(async () => {
        await sequelize.close();
    });

    describe("getState", () => {
        it("has no state, and logs no error, for a task whose tools saved none", async () => {
            const errors = sinon.spy(broker.logger, "error");
            expect(await broker.getState({ taskExecutionId })).to.equal(undefined);
            expect(errors.called).to.equal(false);
        });

        it("returns the state a tool saved for the task", async () => {
            await broker.execute({
                toolId: tool.config.id!,
                requestId: randomUUID(),
                taskExecutionId,
                timestamp: Date.now(),
                toolCall: { name: "mock", arguments: {}, call_id: randomUUID() },
            });
            // execute() saves the state after it returns.
            for (let i = 0; i < 50 && (await ToolStateDb.count({ where: { taskExecutionId } })) === 0; i++) {
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            const state = await broker.getState({ taskExecutionId });
            expect(state?.machineState).to.deep.equal({ state: "test-machine-state" });
        });
    });
});
