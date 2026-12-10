import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, CallToolResult, ListToolsRequestSchema, Tool } from "@modelcontextprotocol/sdk/types.js";
import bodyParser from "body-parser";
import { Request, Response, Router } from "express";
import { IncomingMessage } from "http";
import { Logger } from "../../logging/logger.js";
import { FunctionDocument } from "../../util/openapi.js";
import { WorkerSessionAuthorizationHelper } from "./authorization_helper.js";
import { WorkerSessionDb } from "./db.worker_session.js";
import { WorkerSessionManager } from "./session_manager.js";

/**
 * The task's MCP server for a harness session: the task's functions and
 * nothing else. Stateless streamable HTTP, so any REST API process can
 * answer. Authenticates with the session token, not a user's JWT.
 * Mounted at /worker-sessions/mcp
 */
export const WorkerSessionMcpRouter: Router = (() => {
    const router = Router({ mergeParams: true });

    router.post("/", [
        bodyParser.json({
            limit: "4mb",
        }),
        WorkerSessionAuthorizationHelper.withSessionToken(),
        async (req: Request, res: Response) => {
            const session = res.locals.session as WorkerSessionDb;
            const server = sessionServer(session);
            const transport = new StreamableHTTPServerTransport({
                sessionIdGenerator: undefined,
                enableJsonResponse: true,
            });
            res.on("close", () => {
                transport.close().catch((err: Error) => {
                    Logger.getInstance("worker-session-mcp").error(`close() sessionId=${session.id} error=${err.message}`);
                });
                server.close().catch((err: Error) => {
                    Logger.getInstance("worker-session-mcp").error(`close() sessionId=${session.id} error=${err.message}`);
                });
            });
            try {
                await server.connect(transport);
                // No user JWT here: the session token was checked above, so the MCP SDK gets the plain request.
                await transport.handleRequest(req as IncomingMessage, res, req.body);
            } catch (e) {
                Logger.getInstance("worker-session-mcp").error(`${req.originalUrl} sessionId=${session.id} ${(e as Error).message}`, e);
                if (!res.headersSent) {
                    res.status(500).send([{ message: "Unknown Error handling MCP request" }]);
                }
            }
        },
    ]);

    // Stateless: there is no MCP session to stream to or end.
    router.get("/", (req: Request, res: Response) => {
        res.status(405).set("Allow", "POST").send([{ message: "Method Not Allowed" }]);
    });
    router.delete("/", (req: Request, res: Response) => {
        res.status(405).set("Allow", "POST").send([{ message: "Method Not Allowed" }]);
    });

    return router;
})();

function sessionServer(session: WorkerSessionDb): Server {
    const server = new Server({
        name: "workforce",
        version: "0.1.0",
    }, {
        capabilities: {
            tools: {},
        },
    });
    server.setRequestHandler(ListToolsRequestSchema, () => ({
        tools: session.toModel().functions.map(toTool),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
        const result = await WorkerSessionManager.call(session, request.params.name, request.params.arguments ?? {});
        return {
            isError: !result.success,
            content: [{
                type: "text",
                text: result.text,
            }],
        };
    });
    return server;
}

function toTool(document: FunctionDocument): Tool {
    const parameters = document.parameters as Tool["inputSchema"] | undefined;
    return {
        name: document.name,
        description: document.description,
        inputSchema: {
            ...parameters,
            type: "object",
        },
    };
}
