import assert from "node:assert/strict";
import sinon from "sinon";
import { BehaviorSubject } from "rxjs";
import { OrgUserRelationDb } from "../../../src/identity/db.org_user.js";
import { TaskExecutionUserDb } from "../../../src/objects/task/db.task_execution_users.js";
import { SubscriptionService } from "../../../src/objects/worker/impl/ai/subscription_service.js";

describe("Personal subscription worker", () => {
    const config = { id: "worker", orgId: "org", name: "Personal", description: "Personal worker", type: "ai-worker" as const };
    const chatSession = { id: "session", taskExecutionId: "execution", messages: [] };
    const service = new SubscriptionService(config, "openai");
    const member = (userId: string) => ({ userId } as OrgUserRelationDb);
    const participant = (userId: string) => ({ userId } as TaskExecutionUserDb);
    let previous: { owner?: string; worker?: string };
    beforeEach(() => {
        previous = { owner: process.env.WORKFORCE_PERSONAL_USER_ID, worker: process.env.WORKFORCE_PERSONAL_WORKER_ID };
        process.env.WORKFORCE_PERSONAL_USER_ID = "owner";
        process.env.WORKFORCE_PERSONAL_WORKER_ID = config.id;
    });
    afterEach(() => {
        sinon.restore();
        if (previous.owner === undefined) delete process.env.WORKFORCE_PERSONAL_USER_ID;
        else process.env.WORKFORCE_PERSONAL_USER_ID = previous.owner;
        if (previous.worker === undefined) delete process.env.WORKFORCE_PERSONAL_WORKER_ID;
        else process.env.WORKFORCE_PERSONAL_WORKER_ID = previous.worker;
    });
    it("requires explicit worker and owner configuration", async () => {
        process.env.WORKFORCE_PERSONAL_WORKER_ID = "different-worker";
        await assert.rejects(service.inference({ chatSession }), /Enable this worker/);
        delete process.env.WORKFORCE_PERSONAL_USER_ID;
        await assert.rejects(service.inference({ chatSession }), /Enable this worker/);
    });
    it("rejects shared organizations and foreign or missing task participants", async () => {
        const members = sinon.stub(OrgUserRelationDb, "findAll").resolves([member("owner"), member("teammate")]);
        const participants = sinon.stub(TaskExecutionUserDb, "findAll").resolves([participant("owner")]);
        await assert.rejects(service.inference({ chatSession }), /personal organization and task/);
        members.resolves([member("owner")]);
        for (const ids of [[], ["other"], ["owner", "other"]]) {
            participants.resolves(ids.map(participant));
            await assert.rejects(service.inference({ chatSession }), /personal organization and task/);
        }
    });
    it("honors cancellation before starting inference", async () => {
        sinon.stub(OrgUserRelationDb, "findAll").resolves([member("owner")]);
        sinon.stub(TaskExecutionUserDb, "findAll").resolves([participant("owner")]);
        const reply = await service.inference({ chatSession, cancel: new BehaviorSubject(true) });
        assert.equal(reply.cancelled, true);
        assert.equal(reply.sessionId, chatSession.id);
    });
});
