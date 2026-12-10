import { Op } from "sequelize";
import { Logger } from "../../logging/logger.js";
import { BrokerManager } from "../../manager/broker_manager.js";
import { WebhookRouteManager } from "../../manager/webhook_route_manager.js";
import { BaseModel } from "../base/db.js";
import { ChannelMessageDb } from "../channel/db.message.js";
import { ChannelDb } from "../channel/db.js";
import { DocumentationDb } from "../documentation/db.js";
import { ResourceVersionDb } from "../resource/db.resource_version.js";
import { ResourceWriteDb } from "../resource/db.resource_write.js";
import { ResourceDb } from "../resource/db.js";
import { TaskExecutionDb } from "../task/db.task_execution.js";
import { TaskExecutionUserDb } from "../task/db.task_execution_users.js";
import { TaskDb } from "../task/db.js";
import { ToolStateDb } from "../tool/db.state.js";
import { ToolRequestDb } from "../tool/db.tool_request.js";
import { ToolDb } from "../tool/db.js";
import { TicketRequestDb } from "../tracker/db.ticket_request.js";
import { TrackerDb } from "../tracker/db.js";
import { FlowDb } from "./db.js";
import { FlowDeletionPreview } from "./model.js";

interface FlowObjects {
    tasks: TaskDb[];
    channels: ChannelDb[];
    tools: ToolDb[];
    resources: ResourceDb[];
    trackers: TrackerDb[];
    documentation: DocumentationDb[];
}

/**
 * Deletes a flow with everything it holds and recorded: its objects, their
 * task executions (and, by cascade, those executions' work, chats, sessions
 * and workspaces), channel messages, tool requests, resource versions and
 * ticket requests. Running tasks are cancelled first.
 */
export class FlowDeletion {
    private static logger = Logger.getInstance("FlowDeletion");

    static async preview(flow: FlowDb): Promise<FlowDeletionPreview> {
        const objects = await this.objects(flow);
        const executions = await this.executions(objects);
        const ids = (list: { id: string }[]) => list.map((item) => item.id);
        return {
            flowId: flow.id,
            name: flow.name,
            objects: {
                tasks: objects.tasks.length,
                channels: objects.channels.length,
                tools: objects.tools.length,
                resources: objects.resources.length,
                trackers: objects.trackers.length,
                documentation: objects.documentation.length,
            },
            history: {
                taskExecutions: executions.length,
                runningTaskExecutions: executions.filter((execution) => execution.status === "started").length,
                channelMessages: await ChannelMessageDb.count({ where: { channelId: ids(objects.channels) } }),
                toolRequests: await ToolRequestDb.count({ where: { toolId: ids(objects.tools) } }),
                resourceVersions: await ResourceVersionDb.count({ where: { resourceId: ids(objects.resources) } }),
                ticketRequests: await TicketRequestDb.count({ where: { trackerId: ids(objects.trackers) } }),
            },
        };
    }

    static async delete(flow: FlowDb): Promise<void> {
        const objects = await this.objects(flow);
        const executions = await this.executions(objects);
        for (const execution of executions) {
            if (execution.status === "started") {
                try {
                    BrokerManager.workerBroker.removeTaskExecution(execution.id);
                } catch (error) {
                    this.logger.warn(`delete() flowId=${flow.id} taskExecutionId=${execution.id} couldn't cancel: ${(error as Error).message}`);
                }
            }
        }
        // Executions' webhook routes go too; a failure here doesn't keep the flow.
        try {
            const routes = await WebhookRouteManager.getInstance();
            executions.forEach((execution) => routes.removeRoutesByTaskExecutionId(flow.orgId, execution.id));
        } catch (error) {
            this.logger.warn(`delete() flowId=${flow.id} couldn't remove task routes: ${(error as Error).message}`);
        }

        // History first, in one transaction: nothing in it is an object the engine runs.
        const ids = (list: { id: string }[]) => list.map((item) => item.id);
        const executionIds = ids(executions);
        await flow.sequelize.transaction(async (transaction) => {
            await TaskExecutionUserDb.destroy({ where: { taskExecutionId: { [Op.in]: executionIds } }, transaction });
            // The database cascades to each execution's work requests, chats, sessions, tool states and workspaces.
            await TaskExecutionDb.destroy({ where: { id: { [Op.in]: executionIds } }, transaction });
            await ChannelMessageDb.destroy({ where: { channelId: { [Op.in]: ids(objects.channels) } }, transaction });
            await ToolRequestDb.destroy({ where: { toolId: { [Op.in]: ids(objects.tools) } }, transaction });
            await ToolStateDb.destroy({ where: { toolId: { [Op.in]: ids(objects.tools) } }, transaction });
            await ResourceWriteDb.destroy({ where: { resourceId: { [Op.in]: ids(objects.resources) } }, transaction });
            await ResourceVersionDb.destroy({ where: { resourceId: { [Op.in]: ids(objects.resources) } }, transaction });
            await TicketRequestDb.destroy({ where: { trackerId: { [Op.in]: ids(objects.trackers) } }, transaction });
        });

        // Then the objects, each through its model so the engine is told to drop it, and the flow.
        const all: BaseModel[] = [...objects.tasks, ...objects.tools, ...objects.resources, ...objects.trackers, ...objects.documentation, ...objects.channels];
        for (const object of all) {
            await object.destroy();
        }
        await flow.destroy();
        this.logger.info(`delete() flowId=${flow.id} objects=${all.length} taskExecutions=${executionIds.length}`);
    }

    private static async objects(flow: FlowDb): Promise<FlowObjects> {
        const where = {
            where: {
                flowId: flow.id,
            },
        };
        return {
            tasks: await TaskDb.findAll(where),
            channels: await ChannelDb.findAll(where),
            tools: await ToolDb.findAll(where),
            resources: await ResourceDb.findAll(where),
            trackers: await TrackerDb.findAll(where),
            documentation: await DocumentationDb.findAll(where),
        };
    }

    private static async executions(objects: FlowObjects): Promise<TaskExecutionDb[]> {
        return TaskExecutionDb.findAll({
            where: {
                taskId: objects.tasks.map((task) => task.id),
            },
            attributes: ["id", "status"],
        });
    }
}
