import chai, { expect } from "chai";
import deepEqualInAnyOrder from "deep-equal-in-any-order";
import { randomUUID } from "crypto";
import express, { Application } from "express";
import { auth } from "express-oauth2-jwt-bearer";
import expressWs from "express-ws";
import { setupServer } from "msw/node";
import { Sequelize } from "sequelize-typescript";
import request from "supertest";
import { FlowRouter } from "../../../src/objects/flow/api.js";
import { FlowDb } from "../../../src/objects/flow/db.js";
import { FlowConfig } from "../../../src/objects/flow/model.js";
import { createBasicToolConfig, createOrg, createTaskExecution, createUser, newDb } from "../../helpers/db.js";
import { UserDb } from "../../../src/identity/db.user.js";
import { ChannelMessageDb } from "../../../src/objects/channel/db.message.js";
import { ChannelDb } from "../../../src/objects/channel/db.js";
import { ResourceVersionDb } from "../../../src/objects/resource/db.resource_version.js";
import { ResourceDb } from "../../../src/objects/resource/db.js";
import { TaskExecutionDb } from "../../../src/objects/task/db.task_execution.js";
import { TaskExecutionUserDb } from "../../../src/objects/task/db.task_execution_users.js";
import { TaskDb } from "../../../src/objects/task/db.js";
import { ToolStateDb } from "../../../src/objects/tool/db.state.js";
import { ToolRequestDb } from "../../../src/objects/tool/db.tool_request.js";
import { ToolDb } from "../../../src/objects/tool/db.js";
import { createJwt, issuerHandlers } from "../../helpers/jwt.js";
import { ResourceConfig } from "../../../src/objects/resource/model.js";

chai.use(deepEqualInAnyOrder);

describe("Flow API", () => {
	const app = expressWs(express() as unknown as expressWs.Application).app as unknown as Application & expressWs.WithWebsocketMethod;

	const basicConfig = (customOrgId?: string): FlowConfig => (
		{
			name: "test",
			description: "test",
			orgId: customOrgId || orgId,
			status: "active",
			channels: [
				{
					name: "test-channel",
					orgId: customOrgId || orgId,
					description: "test",
					type: "mock-channel",
					variables: {
						output: "test-channel-output",
					},
				},
			],
			documentation: [],
			resources: [
				{
					name: "test-resource",
					orgId: customOrgId || orgId,
					description: "test",
					type: "mock-resource",
					variables: {
						output: "test-resource-output",
					},
				},
			],
			tools: [],
			trackers: [],
			tasks: [
				{
					name: "test-input-task",
					description: "test",
					type: "mock-task",
					orgId: customOrgId || orgId,
					defaultChannel: "test-channel",
					inputs: {},
					variables: {
						prompt_template: "test",
					},
					subtasks: [{
						name: "test-input-task2",
					}],
					costLimit: 4,
				},
				{
					name: "test-input-task2",
					description: "test",
					type: "mock-task",
					orgId: customOrgId || orgId,
					inputs: {
						message: "test-input-task"
					},
					variables: {
						prompt_template: "test",
					},
					costLimit: 2,
				}
			],
		});

	const basicResourceConfig = (customOrgId?: string): ResourceConfig => ({
		name: "test-resource",
		orgId: customOrgId || orgId,
		description: "test",
		type: "mock-resource",
		variables: {
			output: "test-resource-output",
		},
	});

	let sequelize: Sequelize;
	let orgId: string;
	let jwt: string;
	const server = setupServer(...issuerHandlers);

	before(async () => {
		sequelize = newDb();
		server.listen({ onUnhandledRequest: "bypass" });
		app.use(
			auth({
				issuerBaseURL: "https://localhost:3100/",
				audience: "https://api/",
			})
		);
		orgId = randomUUID();

		app.use("/orgs/:orgId/flows", FlowRouter);
	});
	beforeEach(async () => {
		await sequelize.sync({ force: true });
		await createOrg(orgId);
		const user = await createUser("test-user", orgId);
		jwt = await createJwt({ subject: user.id });

	});

	after(async () => {
		server.close();
		await sequelize.close();
	});

	describe("POST /flows", () => {
		it("should create a new flow", async () => {
			const flowConfig: FlowConfig = basicConfig();

			const response = await request(app)
				.post(`/orgs/${orgId}/flows`)
				.query({ replaceIdsWithNames: true })
				.set("Authorization", `Bearer ${jwt}`)
				.set("Content-Type", "application/json")
				.send(flowConfig)
				.expect(201);

			const flowDb = await FlowDb.findByPk(response.body.id, { include: { all: true } });
			const retrievedFlowConfig = await flowDb!.toModel({ replaceIdsWithNames: true });
			flowConfig.id = flowDb!.id;
			flowConfig.resources![0].id = retrievedFlowConfig.resources![0].id;
			flowConfig.resources![0].flowId = retrievedFlowConfig.resources![0].flowId;

			flowConfig.channels![0].id = retrievedFlowConfig.channels![0].id;
			flowConfig.channels![0].flowId = retrievedFlowConfig.channels![0].flowId;

			flowConfig.tasks![0].id = retrievedFlowConfig.tasks![0].id;
			flowConfig.tasks![0].flowId = retrievedFlowConfig.tasks![0].flowId;

			retrievedFlowConfig.tasks![0].defaultChannel = flowConfig.tasks![0].defaultChannel;
			flowConfig.tasks![1].id = retrievedFlowConfig.tasks![1].id;
			flowConfig.tasks![1].flowId = retrievedFlowConfig.tasks![1].flowId;

			expect(retrievedFlowConfig, "expected flowconfig to equal retrieved").to.deep.equalInAnyOrder(flowConfig);
			expect(response.body, "expected flowconfig to equal responsebody").to.deep.equalInAnyOrder(flowConfig);
		});
		it("should not create a new flow for a different org", async () => {
			const otherOrgId = randomUUID();
			await createOrg(otherOrgId);

			const flowConfig: FlowConfig = basicConfig(otherOrgId);
			await request(app)
				.post(`/orgs/${otherOrgId}/flows`)
				.set("Authorization", `Bearer ${jwt}`)
				.set("Content-Type", "application/json")
				.send(flowConfig)
				.expect(404);
		});
		it("should create a flow with tools, and then remove the tools by updating the flow", async () => {
			const flowConfig: FlowConfig = basicConfig();
			flowConfig.tools = [{
				name: "test-tool",
				description: "test",
				type: "mock-tool",
				orgId: orgId,
				variables: {
					output: "test-tool-output",
				},
			}]
			flowConfig.tasks![0].tools = [{ name: "test-tool" }];

			const response = await request(app)
				.post(`/orgs/${orgId}/flows`)
				.set("Authorization", `Bearer ${jwt}`)
				.set("Content-Type", "application/json")
				.send(flowConfig)
				.expect(201);

			const flowDb = await FlowDb.findByPk(response.body.id, { include: { all: true } });
			const retrievedFlowConfig = await flowDb!.toModel({ replaceIdsWithNames: true });

			expect(retrievedFlowConfig.tasks?.[0]?.tools?.length).to.equal(1, "expected 1 tool");

			delete retrievedFlowConfig.tasks![0].tools;

			const updated = await request(app)
				.post(`/orgs/${orgId}/flows`)
				.set("Authorization", `Bearer ${jwt}`)
				.set("Content-Type", "application/json")
				.send(retrievedFlowConfig)
				.expect(201);
			expect(updated.body.tasks?.[0]?.tools?.length).to.equal(undefined, "expected no tools");
		});
	});
	describe("GET /flows/:id", () => {
		it("should retrieve a flow", async () => {
			const flowConfig: FlowConfig = basicConfig();
			const flowDb = await new FlowDb().loadModel(flowConfig);
			flowConfig.id = flowDb.id;
			await flowDb.save();

			const response = await request(app)
				.get(`/orgs/${orgId}/flows/${flowDb.id}`)
				.query({ replaceIdsWithNames: true })
				.set("Authorization", `Bearer ${jwt}`)
				.set("Content-Type", "application/json")
				.expect(200);
			flowConfig.resources![0].id = response.body.resources![0].id;
			flowConfig.resources![0].flowId = response.body.resources![0].flowId;
			flowConfig.channels![0].id = response.body.channels![0].id;
			flowConfig.channels![0].flowId = response.body.channels![0].flowId;
			flowConfig.tasks![0].id = response.body.tasks![0].id;
			flowConfig.tasks![0].flowId = response.body.tasks![0].flowId;
			flowConfig.tasks![1].id = response.body.tasks![1].id;
			flowConfig.tasks![1].flowId = response.body.tasks![1].flowId;

			expect(response.body).to.deep.equalInAnyOrder(flowConfig);
		});
		it("should not retrieve a flow for a different org", async () => {
			const otherOrgId = randomUUID();
			await createOrg(otherOrgId);

			const flowConfig: FlowConfig = basicConfig(otherOrgId);
			const flowDb = await new FlowDb().loadModel(flowConfig);
			flowConfig.id = flowDb.id;
			await flowDb.save();

			await request(app)
				.get(`/org/${otherOrgId}/flows/${flowDb.id}`)
				.set("Authorization", `Bearer ${jwt}`)
				.set("Content-Type", "application/json")
				.expect(404);
		});
	});
	describe("GET /flows", () => {
		it("should retrieve all flows for an org", async () => {
			const flowConfig: FlowConfig = basicConfig();
			const flowDb = await new FlowDb().loadModel(flowConfig);
			flowConfig.id = flowDb.id;
			await flowDb.save();

			const response = await request(app)
				.get(`/orgs/${orgId}/flows`)
				.set("Authorization", `Bearer ${jwt}`)
				.expect(200);

			expect(response.body).to.deep.equal([
				{
					name: flowConfig.name,
					description: flowConfig.description,
					orgId: flowConfig.orgId,
					id: flowConfig.id,
					status: flowConfig.status,
				},
			]);
		});
		it("should not retrieve flows for a different org", async () => {
			const otherOrgId = randomUUID();
			await createOrg(otherOrgId);

			const flowConfig: FlowConfig = basicConfig(otherOrgId);
			const flowDb = await new FlowDb().loadModel(flowConfig);
			flowConfig.id = flowDb.id;
			await flowDb.save();

			await request(app)
				.get(`/orgs/${otherOrgId}/flows`)
				.set("Authorization", `Bearer ${jwt}`)
				.set("Content-Type", "application/json")
				.expect(404);

			const response = await request(app)
				.get(`/orgs/${orgId}/flows`)
				.set("Authorization", `Bearer ${jwt}`)
				.set("Content-Type", "application/json")
				.expect(200);

			expect(response.body).to.deep.equal([]);
		});
	});
	describe("PUT /flows/:id", () => {
		it("should update a flow", async () => {
			const flowConfig: FlowConfig = basicConfig();
			const flowDb = await new FlowDb().loadModel(flowConfig);
			flowConfig.id = flowDb.id;
			await flowDb.save();

			const updatedFlowConfig: FlowConfig = basicConfig();
			updatedFlowConfig.name = "updated name";

			await request(app)
				.put(`/orgs/${orgId}/flows/${flowDb.id}`)
				.set("Authorization", `Bearer ${jwt}`)
				.set("Content-Type", "application/json")
				.send(updatedFlowConfig)
				.expect(200);

			const updatedFlowDb = await FlowDb.findByPk(flowDb.id, { include: { all: true } });
			const retrievedFlowConfig = await updatedFlowDb!.toModel({ replaceIdsWithNames: true });
			updatedFlowConfig.id = flowDb.id;
			updatedFlowConfig.resources![0].id = retrievedFlowConfig.resources![0].id;
			updatedFlowConfig.resources![0].flowId = retrievedFlowConfig.resources![0].flowId;
			updatedFlowConfig.channels![0].id = retrievedFlowConfig.channels![0].id;
			updatedFlowConfig.channels![0].flowId = retrievedFlowConfig.channels![0].flowId;
			updatedFlowConfig.tasks![0].id = retrievedFlowConfig.tasks![0].id;
			updatedFlowConfig.tasks![0].flowId = retrievedFlowConfig.tasks![0].flowId;
			retrievedFlowConfig.tasks![0].defaultChannel = flowConfig.tasks![0].defaultChannel;

			updatedFlowConfig.tasks![1].id = retrievedFlowConfig.tasks![1].id;
			updatedFlowConfig.tasks![1].flowId = retrievedFlowConfig.tasks![1].flowId;

			updatedFlowConfig.id = flowDb.id;
			expect(retrievedFlowConfig).to.deep.equalInAnyOrder(updatedFlowConfig);
		});
		it("deletes the objects an update removes, with their history", async () => {
			const flowDb = await new FlowDb().loadModel(basicConfig());
			await flowDb.save();
			const tool = await new ToolDb().loadModel({ ...createBasicToolConfig(orgId, flowDb.id), flowId: flowDb.id });
			await tool.save();
			const kept = (await TaskDb.findOne({ where: { flowId: flowDb.id, name: "test-input-task" } }))!;
			const removed = (await TaskDb.findOne({ where: { flowId: flowDb.id, name: "test-input-task2" } }))!;
			const [channel] = await ChannelDb.findAll({ where: { flowId: flowDb.id } });
			const [resource] = await ResourceDb.findAll({ where: { flowId: flowDb.id } });
			const keptExecution = await createTaskExecution(orgId, kept.id);
			const removedExecution = await createTaskExecution(orgId, removed.id);
			await ChannelMessageDb.create({ channelId: channel.id, taskExecutionId: keptExecution.id });
			await ToolRequestDb.create({ toolId: tool.id, taskExecutionId: keptExecution.id, status: "complete" });
			await ToolStateDb.create({ toolId: tool.id, taskExecutionId: keptExecution.id });
			await ResourceVersionDb.create({ resourceId: resource.id, timestamp: Date.now() });

			const updated = basicConfig();
			updated.resources = [];
			updated.tasks = [{ ...updated.tasks![0], subtasks: [] }];
			await request(app)
				.put(`/orgs/${orgId}/flows/${flowDb.id}`)
				.set("Authorization", `Bearer ${jwt}`)
				.send(updated)
				.expect(200);

			expect(await ToolDb.findByPk(tool.id)).to.equal(null);
			expect(await ToolRequestDb.count()).to.equal(0);
			expect(await ToolStateDb.count()).to.equal(0);
			expect(await ResourceDb.findByPk(resource.id)).to.equal(null);
			expect(await ResourceVersionDb.count()).to.equal(0);
			expect(await TaskDb.findByPk(removed.id)).to.equal(null);
			expect(await TaskExecutionDb.findByPk(removedExecution.id)).to.equal(null);
			expect(await TaskExecutionDb.findByPk(keptExecution.id)).to.not.equal(null);
			expect(await ChannelMessageDb.count({ where: { channelId: channel.id } })).to.equal(1);
		});
		it("deletes a removed tool whose type has been retired", async () => {
			const flowDb = await new FlowDb().loadModel(basicConfig());
			await flowDb.save();
			const tool = await new ToolDb().loadModel({ ...createBasicToolConfig(orgId, flowDb.id), flowId: flowDb.id });
			await tool.save();
			// A row saved before its type was retired.
			await ToolDb.update({ type: "retired-tool" }, { where: { id: tool.id }, validate: false });

			await request(app)
				.put(`/orgs/${orgId}/flows/${flowDb.id}`)
				.set("Authorization", `Bearer ${jwt}`)
				.send(basicConfig())
				.expect(200);

			expect(await ToolDb.findByPk(tool.id)).to.equal(null);
		});
		it("should not update a flow for a different org", async () => {
			const otherOrgId = randomUUID();
			await createOrg(otherOrgId);

			const flowConfig: FlowConfig = basicConfig(otherOrgId);
			const flowDb = await new FlowDb().loadModel(flowConfig);
			flowConfig.id = flowDb.id;
			await flowDb.save();

			const updatedFlowConfig: FlowConfig = basicConfig(otherOrgId);

			await request(app)
				.put(`/org/${orgId}/flows/${flowDb.id}`)
				.set("Authorization", `Bearer ${jwt}`)
				.set("Content-Type", "application/json")
				.send(updatedFlowConfig)
				.expect(404);
		});
	});
	describe("DELETE /flows/:id", () => {
		it("should delete a flow", async () => {
			const flowConfig: FlowConfig = basicConfig();
			const flowDb = await new FlowDb().loadModel(flowConfig);
			flowConfig.id = flowDb.id;
			await flowDb.save();

			await request(app)
				.delete(`/orgs/${orgId}/flows/${flowDb.id}`)
				.set("Authorization", `Bearer ${jwt}`)
				.set("Content-Type", "application/json")
				.expect(200);

			const retrievedFlowDb = await FlowDb.findByPk(flowDb.id);
			expect(retrievedFlowDb).to.be.null;
		});
		it("deletes a flow that has run, with its objects and history, after showing what will go", async () => {
			const flowDb = await new FlowDb().loadModel(basicConfig());
			await flowDb.save();
			const [task] = await TaskDb.findAll({ where: { flowId: flowDb.id } });
			const [channel] = await ChannelDb.findAll({ where: { flowId: flowDb.id } });
			const tool = await new ToolDb().loadModel({ ...createBasicToolConfig(orgId, flowDb.id), flowId: flowDb.id });
			await tool.save();
			const [resource] = await ResourceDb.findAll({ where: { flowId: flowDb.id } });
			const execution = await createTaskExecution(orgId, task.id);
			await execution.update({ status: "started" });
			await createTaskExecution(orgId, task.id);
			const userId = (await UserDb.findOne())!.id;
			await TaskExecutionUserDb.create({ taskExecutionId: execution.id, userId });
			await ChannelMessageDb.create({ channelId: channel.id, taskExecutionId: execution.id });
			await ToolRequestDb.create({ toolId: tool.id, taskExecutionId: execution.id, status: "complete" });
			await ResourceVersionDb.create({ resourceId: resource.id, timestamp: Date.now() });

			const preview = await request(app)
				.get(`/orgs/${orgId}/flows/${flowDb.id}/deletion`)
				.set("Authorization", `Bearer ${jwt}`)
				.expect(200);
			expect(preview.body).to.deep.include({
				flowId: flowDb.id,
				objects: { tasks: 2, channels: 1, tools: 1, resources: 1, trackers: 0, documentation: 0 },
				history: { taskExecutions: 2, runningTaskExecutions: 1, channelMessages: 1, toolRequests: 1, resourceVersions: 1, ticketRequests: 0 },
			});

			const deleted = await request(app)
				.delete(`/orgs/${orgId}/flows/${flowDb.id}`)
				.set("Authorization", `Bearer ${jwt}`)
				.expect(200);
			expect(deleted.body).to.deep.equal({ id: flowDb.id, deleted: true });
			expect(await FlowDb.findByPk(flowDb.id)).to.equal(null);
			expect(await TaskDb.count({ where: { flowId: flowDb.id } })).to.equal(0);
			expect(await TaskExecutionDb.count({ where: { taskId: task.id } })).to.equal(0);
			expect(await ChannelMessageDb.count()).to.equal(0);
			expect(await ToolRequestDb.count()).to.equal(0);
			expect(await ResourceVersionDb.count()).to.equal(0);
		});
		it("previews deletions only in the caller's organization", async () => {
			const otherOrgId = randomUUID();
			await createOrg(otherOrgId);
			const flowDb = await new FlowDb().loadModel(basicConfig(otherOrgId));
			await flowDb.save();
			await request(app)
				.get(`/orgs/${orgId}/flows/${flowDb.id}/deletion`)
				.set("Authorization", `Bearer ${jwt}`)
				.expect(404);
		});
		it("should not delete a flow for a different org", async () => {
			const otherOrgId = randomUUID();
			await createOrg(otherOrgId);

			const flowConfig: FlowConfig = basicConfig(otherOrgId);
			const flowDb = await new FlowDb().loadModel(flowConfig);
			flowConfig.id = flowDb.id;
			await flowDb.save();

			await request(app)
				.delete(`/org/${otherOrgId}/flows/${flowDb.id}`)
				.set("Authorization", `Bearer ${jwt}`)
				.set("Content-Type", "application/json")
				.expect(404);
		});
	});
});
