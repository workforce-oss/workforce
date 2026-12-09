import { expect } from "chai";
import { BehaviorSubject } from "rxjs";
import sinon from "sinon";
import { OrgUserRelationDb } from "../../../src/identity/db.org_user.js";
import { TaskExecutionUserDb } from "../../../src/objects/task/db.task_execution_users.js";
import { SubscriptionService } from "../../../src/objects/worker/impl/ai/subscription_service.js";

describe("Subscription AI service", () => {
    const config = { id: "worker", orgId: "org", name: "Personal", description: "Personal worker", type: "ai-worker" as const };
    const chatSession = { id: "session", taskExecutionId: "execution", messages: [] };
    const service = new SubscriptionService(config, "openai");
    const member = (userId: string) => ({ userId } as OrgUserRelationDb);
    const participant = (userId: string) => ({ userId } as TaskExecutionUserDb);
    let previousOwner: string | undefined;

    const rejection = async (promise: Promise<unknown>): Promise<string> => {
        try {
            await promise;
        } catch (error) {
            return (error as Error).message;
        }
        throw new Error("expected a rejection");
    };

    beforeEach(() => {
        previousOwner = process.env.WORKFORCE_PERSONAL_USER_ID;
        process.env.WORKFORCE_PERSONAL_USER_ID = "owner";
    });

    afterEach(() => {
        sinon.restore();
        if (previousOwner === undefined) {
            delete process.env.WORKFORCE_PERSONAL_USER_ID;
        } else {
            process.env.WORKFORCE_PERSONAL_USER_ID = previousOwner;
        }
    });

    it("requires the engine owner to be configured", async () => {
        delete process.env.WORKFORCE_PERSONAL_USER_ID;
        expect(await rejection(service.inference({ chatSession }))).to.match(/WORKFORCE_PERSONAL_USER_ID/);
    });

    it("serves only the owner's own organization and tasks", async () => {
        const members = sinon.stub(OrgUserRelationDb, "findAll").resolves([member("owner"), member("teammate")]);
        const participants = sinon.stub(TaskExecutionUserDb, "findAll").resolves([participant("owner")]);
        expect(await rejection(service.inference({ chatSession }))).to.match(/personal organization and task/);

        members.resolves([member("owner")]);
        for (const ids of [[], ["other"], ["owner", "other"]]) {
            participants.resolves(ids.map(participant));
            expect(await rejection(service.inference({ chatSession }))).to.match(/personal organization and task/);
        }
    });

    it("honors cancellation before starting inference", async () => {
        sinon.stub(OrgUserRelationDb, "findAll").resolves([member("owner")]);
        sinon.stub(TaskExecutionUserDb, "findAll").resolves([participant("owner")]);
        const reply = await service.inference({ chatSession, cancel: new BehaviorSubject(true) });
        expect(reply.cancelled).to.equal(true);
        expect(reply.sessionId).to.equal(chatSession.id);
    });
});
