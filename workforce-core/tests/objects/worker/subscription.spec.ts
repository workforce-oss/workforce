import { expect } from "chai";
import { randomUUID } from "crypto";
import { BehaviorSubject, Subscription } from "rxjs";
import { Sequelize } from "sequelize-typescript";
import { CodingAgentBroker } from "../../../src/coding_agent/broker.js";
import { CodingAgentDb } from "../../../src/coding_agent/db.coding_agent.js";
import { CodingTurnDb } from "../../../src/coding_agent/db.coding_turn.js";
import { CodingTurnClaim, CodingTurnEvent } from "../../../src/coding_agent/model.js";
import { CodingTurnManager } from "../../../src/coding_agent/turn_manager.js";
import { UserDb } from "../../../src/identity/db.user.js";
import { BrokerManager } from "../../../src/manager/broker_manager.js";
import { TaskExecutionUserDb } from "../../../src/objects/task/db.task_execution_users.js";
import { SubscriptionService } from "../../../src/objects/worker/impl/ai/subscription_service.js";
import { ChatSession, WorkerConfig } from "../../../src/objects/worker/model.js";
import { createBasicFlow, createBasicTask, createOrg, createTaskExecution, createUser, newDb } from "../../helpers/db.js";

describe("Subscription AI service", () => {
    let sequelize: Sequelize;
    let orgId: string;
    let ownerId: string;
    let machine: CodingAgentDb;
    let connectionId: string;
    let chatSession: ChatSession;
    let config: WorkerConfig;
    let events: CodingTurnEvent[];
    let machineErrors: Error[];
    const subscriptions: Subscription[] = [];

    const rejection = async (promise: Promise<unknown>): Promise<string> => {
        try {
            await promise;
        } catch (error) {
            return (error as Error).message;
        }
        throw new Error("expected a rejection");
    };

    const participants = async (userIds: string[]) => {
        await TaskExecutionUserDb.destroy({ where: { taskExecutionId: chatSession.taskExecutionId } });
        for (const userId of userIds) {
            await TaskExecutionUserDb.create({ taskExecutionId: chatSession.taskExecutionId, userId });
        }
    };

    // Plays the machine: claims each turn as it is announced and answers it.
    const machineAnswers = (answer: (claim: CodingTurnClaim) => { failed: boolean; output: string } | undefined) => {
        subscriptions.push(events$.subscribe((event) => {
            if (event.type !== "available") {
                return;
            }
            CodingTurnManager.claim(machine, { connectionId, providers: ["openai"] }).then(async (claim) => {
                const reply = claim ? answer(claim) : undefined;
                if (claim && reply) {
                    await CodingTurnManager.finish(machine, claim.id, { connectionId, ...reply });
                }
            }).catch((error: Error) => {
                machineErrors.push(error);
            });
        }));
    };

    let events$: Awaited<ReturnType<typeof CodingAgentBroker.turnEvents>>;

    before(async () => {
        sequelize = newDb();
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        await BrokerManager.reset({ mode: "in-memory" });
        orgId = randomUUID();
        ownerId = randomUUID();
        await createOrg(orgId);
        await createUser(ownerId, orgId);
        connectionId = randomUUID();
        machine = await CodingAgentDb.create({
            orgId,
            userId: ownerId,
            name: "Laptop",
            secretDigest: randomUUID(),
            connectionId,
            lastSeenAt: new Date(),
        });
        const flow = await createBasicFlow(orgId);
        const task = await createBasicTask(orgId, flow.id);
        const execution = await createTaskExecution(orgId, task.id);
        chatSession = {
            id: "session",
            taskExecutionId: execution.id,
            messages: [{ id: "m1", sessionId: "session", role: "user", text: "Summarize the plan", timestamp: Date.now() }],
        };
        await participants([ownerId]);
        config = {
            id: randomUUID(),
            orgId,
            name: "Personal",
            description: "Personal worker",
            type: "ai-worker",
            variables: {
                model: "subscription-openai",
                machine: machine.id,
            },
        };
        events = [];
        machineErrors = [];
        events$ = await CodingAgentBroker.turnEvents("in-memory");
        subscriptions.push(events$.subscribe((event) => events.push(event)));
    });

    afterEach(() => {
        expect(machineErrors).to.deep.equal([]);
        subscriptions.splice(0).forEach((subscription) => subscription.unsubscribe());
    });

    after(async () => {
        await sequelize.close();
    });

    it("requires a registered machine", async () => {
        delete config.variables!.machine;
        expect(await rejection(new SubscriptionService(config, "openai").inference({ chatSession }))).to.match(/registered machine/);

        machine.pairingExpiresAt = new Date(Date.now() + 60_000);
        await machine.save();
        config.variables!.machine = machine.id;
        expect(await rejection(new SubscriptionService(config, "openai").inference({ chatSession }))).to.match(/registered machine/);
    });

    it("serves only tasks of the machine's owner", async () => {
        const service = new SubscriptionService(config, "openai");
        const teammate = randomUUID();
        await UserDb.create({ id: teammate, username: "teammate", email: "teammate@example.com", firstName: "t", lastName: "m" });
        for (const ids of [[], [teammate], [ownerId, teammate]]) {
            await participants(ids);
            expect(await rejection(service.inference({ chatSession }))).to.match(/owner of its machine/);
        }
        expect(await CodingTurnDb.count()).to.equal(0);
    });

    it("runs the turn on the machine and reads its reply", async () => {
        let prompt = "";
        machineAnswers((claim) => {
            prompt = claim.prompt;
            return { failed: false, output: "```json\n{\"text\":\"Here is the summary\"}\n```" };
        });
        const reply = await new SubscriptionService(config, "openai").inference({ chatSession });
        expect(reply.text).to.equal("Here is the summary");
        expect(prompt).to.contain("Summarize the plan");
        expect(await CodingTurnDb.count()).to.equal(0);
    });

    it("reports the machine's failure", async () => {
        machineAnswers(() => ({ failed: true, output: "Use codex login and select Sign in with ChatGPT." }));
        expect(await rejection(new SubscriptionService(config, "openai").inference({ chatSession }))).to.match(/codex login/);
    });

    it("withdraws a waiting turn when the task is cancelled", async () => {
        const cancel = new BehaviorSubject(false);
        subscriptions.push(events$.subscribe((event) => {
            if (event.type === "available") {
                cancel.next(true);
            }
        }));
        const reply = await new SubscriptionService(config, "openai").inference({ chatSession, cancel });
        expect(reply.cancelled).to.equal(true);
        // The withdrawal finishes after the reply.
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(await CodingTurnDb.count()).to.equal(0);
        expect(events.map((event) => event.type)).to.deep.equal(["available", "cancelled"]);
    });

    it("honors cancellation before queueing a turn", async () => {
        const reply = await new SubscriptionService(config, "openai").inference({ chatSession, cancel: new BehaviorSubject(true) });
        expect(reply.cancelled).to.equal(true);
        expect(events).to.deep.equal([]);
    });
});
