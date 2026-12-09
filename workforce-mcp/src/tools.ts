import { randomUUID } from "crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { WorkforceAPIClient } from "workforce-api-client";
import { FlowConfig } from "workforce-core/model";
import { buildWorkflow } from "workforce-core/workflow";
import { z } from "zod";
import { McpConfiguration } from "./config.js";

const id = z.string().uuid();

/**
 * Registers the Workforce tools. Every tool reads through WorkforceAPIClient,
 * so callers see the same access rules as Excelsior.
 *
 * Forms are created only by the workforce-collaboration-tool inside a task, so
 * no tool here opens one. Private answers are {{secret:<id>}} references; their values stay in the secret manager.
 */
export function registerTools(server: McpServer, config: McpConfiguration, authorize: () => Promise<void>): void {
    const orgId = config.orgId;

    async function respond(run: () => Promise<unknown>): Promise<CallToolResult> {
        try {
            await authorize();
            const result = await run();
            return {
                content: [{ type: "text", text: JSON.stringify(result) }],
            };
        } catch (e) {
            return {
                isError: true,
                content: [{ type: "text", text: `Workforce request failed: ${(e as Error).message}` }],
            };
        }
    }

    function excelsiorLink(params: Record<string, string | undefined>): string {
        const link = new URL(config.excelsiorUrl);
        for (const [key, value] of Object.entries(params)) {
            if (value) {
                link.searchParams.set(key, value);
            }
        }
        return link.href;
    }

    server.registerTool("list_channels", {
        description: "List accessible Workforce channels with the workflow (flowId) each belongs to.",
        annotations: { readOnlyHint: true },
    }, () => respond(async () => {
        const flows = await WorkforceAPIClient.FlowAPI.list({ orgId });
        return flows.flatMap((flow) => (flow.channels ?? []).map((channel) => ({
            id: channel.id,
            name: channel.name,
            description: channel.description,
            type: channel.type,
            flowId: flow.id,
            flowName: flow.name,
            flowStatus: flow.status,
        })));
    }));

    server.registerTool("list_workflows", {
        description: "List workflows in the configured organization.",
        annotations: { readOnlyHint: true },
    }, () => respond(async () => {
        const flows = await WorkforceAPIClient.FlowAPI.list({ orgId });
        return flows.map((flow) => ({
            id: flow.id,
            name: flow.name,
            description: flow.description,
            status: flow.status,
        }));
    }));

    server.registerTool("get_workflow", {
        description: "Read a workflow's tasks, channels and connections.",
        inputSchema: {
            flowId: id,
        },
        annotations: { readOnlyHint: true },
    }, ({ flowId }) => respond(async () => {
        return await WorkforceAPIClient.FlowAPI.get(flowId, {
            orgId,
            queryParams: { replaceIdsWithNames: "true" },
        });
    }));

    server.registerTool("create_workflow_draft", {
        description: "Create an inactive workflow with a native channel and ordered tasks in the configured organization.",
        inputSchema: {
            name: z.string().min(1).max(255),
            description: z.string().min(1).max(2048),
            steps: z.array(z.object({
                name: z.string().min(1).max(255),
                instruction: z.string().min(1).max(2048),
            })).min(1).max(64),
        },
        annotations: { readOnlyHint: false },
    }, (outline) => respond(async () => {
        const created = await WorkforceAPIClient.FlowAPI.create(buildWorkflow(outline, orgId), {
            orgId,
            queryParams: { createOnly: "true" },
        });
        if (Array.isArray(created)) {
            throw new Error(created.map((error) => error.message).join("; "));
        }
        const flow: FlowConfig = created;
        return {
            id: flow.id,
            name: flow.name,
            status: flow.status,
        };
    }));

    server.registerTool("get_messages", {
        description: "Read a channel's timeline, oldest first. Pass the id of the oldest returned message as before for older entries.",
        inputSchema: {
            flowId: id,
            channelId: id,
            threadId: z.string().max(160).optional(),
            before: id.optional(),
        },
        annotations: { readOnlyHint: true },
    }, ({ flowId, channelId, threadId, before }) => respond(async () => {
        const queryParams: Record<string, string> = {};
        if (threadId) {
            queryParams.threadId = threadId;
        }
        if (before) {
            queryParams.before = before;
        }
        return await WorkforceAPIClient.InboxAPI.list({
            orgId,
            flowId,
            channelId,
            queryParams,
        });
    }));

    server.registerTool("get_provider_history", {
        description: "Import a page of Slack or Discord history. Use threadId for replies or cursor for the next page.",
        inputSchema: {
            flowId: id,
            channelId: id,
            threadId: z.string().max(160).optional(),
            cursor: z.string().max(1024).optional(),
        },
        annotations: { readOnlyHint: false },
    }, ({ flowId, channelId, threadId, cursor }) => respond(async () => {
        return await WorkforceAPIClient.InboxAPI.history({
            orgId,
            flowId,
            channelId,
            threadId,
            cursor,
        });
    }));

    server.registerTool("send_message", {
        description: "Send text through a Workforce channel. Use replyTo for an existing thread. Reuse requestId on retry.",
        inputSchema: {
            flowId: id,
            channelId: id,
            text: z.string().min(1).max(12000),
            replyTo: id.optional(),
            requestId: id.optional(),
        },
        annotations: { readOnlyHint: false },
    }, ({ flowId, channelId, text, replyTo, requestId }) => respond(async () => {
        return await WorkforceAPIClient.InboxAPI.send({
            id: requestId ?? randomUUID(),
            text,
            replyTo,
        }, {
            orgId,
            flowId,
            channelId,
        });
    }));

    server.registerTool("show_workflow", {
        description: "Share a workflow diagram and machine-readable state in an Excelsior channel.",
        inputSchema: {
            flowId: id,
            channelId: id,
            workflowId: id,
            threadId: z.string().max(160).optional(),
        },
        annotations: { readOnlyHint: false },
    }, ({ flowId, channelId, workflowId, threadId }) => respond(async () => {
        const message = await WorkforceAPIClient.InboxAPI.send({
            threadId,
            card: {
                type: "workflow",
                flowId: workflowId,
            },
        }, {
            orgId,
            flowId,
            channelId,
        });
        return {
            message,
            url: excelsiorLink({
                orgId,
                flowId,
                channelId,
                workflowId,
                threadId: message.threadId,
            }),
        };
    }));

    server.registerTool("read_card", {
        description: "Read a card in a channel's timeline: the workflow it shows, the form's answers (private answers are {{secret:<id>}} references), or the coding run.",
        inputSchema: {
            flowId: id,
            channelId: id,
            messageId: id,
        },
        annotations: { readOnlyHint: true },
    }, ({ flowId, channelId, messageId }) => respond(async () => {
        const message = await WorkforceAPIClient.InboxAPI.get(messageId, {
            orgId,
            flowId,
            channelId,
        });
        switch (message.card?.type) {
            case "form":
                return {
                    message,
                    form: await WorkforceAPIClient.FormAPI.get(message.card.formId, { orgId }),
                };
            case "coding-run":
                return {
                    message,
                    codingRun: await WorkforceAPIClient.CodingRunAPI.get(message.card.runId, { orgId }),
                };
            case "workflow":
                return {
                    message,
                    workflow: await WorkforceAPIClient.FlowAPI.get(message.card.flowId, {
                        orgId,
                        queryParams: { replaceIdsWithNames: "true" },
                    }),
                };
            default:
                throw new Error(`message ${messageId} has no card`);
        }
    }));
}
