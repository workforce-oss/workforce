import { expect } from "chai";
import { randomUUID } from "crypto";
import { Sequelize } from "sequelize-typescript";
import { NativeChannel } from "../../../src/objects/channel/impl/native/native_channel.js";
import { newDb } from "../../helpers/db.js";

describe("Native channel", () => {
    let sequelize: Sequelize;
    let channel: NativeChannel;

    before(() => {
        sequelize = newDb();
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        channel = new NativeChannel({ id: randomUUID(), orgId: randomUUID(), name: "Reviews", description: "", type: "native-channel", variables: {} }, () => undefined);
        await channel.initializeDataCache();
    });

    after(async () => {
        await sequelize.close();
    });

    it("continues the thread of the message that started a task", async () => {
        const taskExecutionId = randomUUID();
        await channel.establishSession(taskExecutionId, { threadId: "thread-1" });
        expect(await channel.getThreadId(taskExecutionId)).to.equal("thread-1");
    });

    it("gives a task started without a message, by a resource or a tracker, its own thread", async () => {
        const taskExecutionId = randomUUID();
        await channel.establishSession(taskExecutionId, {});
        expect(await channel.getThreadId(taskExecutionId)).to.equal(taskExecutionId);
        // Its worker's replies have somewhere to go.
        await channel.message({ channelId: channel.config.id!, workerId: "worker", taskExecutionId, senderId: "worker", messageId: "m1", message: "Reviewing.", timestamp: Date.now() });
    });
});
