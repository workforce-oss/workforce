import { Application, Request, RequestHandler, Response, Router } from "express";
import { AuthOptions, auth } from "express-oauth2-jwt-bearer";
import expressWs from "express-ws";
import { BrokerManager, BrokerMode, ChannelDb, ChannelMessageDb, ChannelRouter, CodingAgentDb, CodingAgentRepositoryDb, TaskWorkspaceDb, CodingAgentDeviceRouter, CodingAgentRelay, CodingAgentRouter, CodingPreferenceDb, CodingRunDb, CodingTurnDb, CodingRunRouter, FormDb, FormRouter, SecretReferenceDb, InboxMessageDb, InboxRouter, ChannelSessionDb, Configuration, CredentialDb, CredentialRouter, DocumentationDb, DocumentationRouter, DocumentDb, DocumentRelationDb, DocumentRepositoryDb, DocumentRepositoryRouter, FlowDb, FlowRouter, LocalIdentityDb, MapFactory, OAuth2Server, OAuthKeysDb, OrgDb, OrgRouter, OrgUserRelationDb, Outbox, ResourceDb, ResourceRouter, ResourceVersionDb, ResourceWriteDb, SkillDb, SkillRouter, SpaceDb, SpaceUserRelationDb, SubjectFactory, TaskDb, TaskExecutionDb, TaskExecutionRequest, TaskExecutionResponse, TaskExecutionRouter, TaskExecutionUserDb, TaskRouter, TicketRequestDb, ToolDb, ToolImageRouter, ToolRequestDb, ToolRouter, ToolStateDb, TrackerDb, TrackerRouter, UserAccessTokenDb, UserAccessTokenRouter, UserDb, UserRouter, WebhookRouteDb, WebhookSocketAuthMessage, WorkerChatMessageDb, WorkerChatSessionDb, WorkerDb, WorkerRouter, WorkerSessionMcpRouter, WorkforceClient, WorkRequestDb, WorkerSessionDb, } from "workforce-core";
import WebSocket from "ws";
import { BaseComponent } from "../base.js";
import { WorkforceComponent } from "../model.js";
import { ModelCtor, Sequelize } from "sequelize-typescript";
import cors from "cors";
import { fileURLToPath } from "url";

// Built by scripts/pack-agent.mjs and served to machines that install the coding agent.
const codingAgentPackage = fileURLToPath(new URL("../../../dist/workforce-agent.tgz", import.meta.url));

export class RestApiComponent extends BaseComponent {
    oauth2Server?: OAuth2Server;

    constructor(componentName: WorkforceComponent) {
        super(componentName);
    }

    async init(app: expressWs.WithWebsocketMethod & Application): Promise<void> {
        if (Configuration.EnableLocalAuth) {
            const authCache = await MapFactory.for<Record<string, string>>(
                "auth_cache",
                "local"
            );
            const oauth2Server = new OAuth2Server(authCache);
            this.oauth2Server = oauth2Server;

            const oath2Router = Router({ mergeParams: true });
            oath2Router.get("/", cors(), oauth2Server.expressHandlers.discovery);
            oath2Router.get("/.well-known/openid-configuration", cors(), oauth2Server.expressHandlers.discovery);
            oath2Router.get("/.well-known/jwks.json", cors(), oauth2Server.expressHandlers.config);
            oath2Router.post("/token", cors(), oauth2Server.expressHandlers.token);
            oath2Router.get("/authorize", cors(), oauth2Server.expressHandlers.authorize);
            oath2Router.post("/login", cors(), oauth2Server.expressHandlers.login);


            app.use("/insecure", oath2Router);
        }

        this.logger.info(`${this.componentName} is ready`);

    }

    dbModels(): ModelCtor[] {
        const models: ModelCtor[] = [
            Outbox,
            WebhookRouteDb,
            CredentialDb,
            FlowDb,
            ChannelDb,
            ChannelMessageDb,
            InboxMessageDb,
            ChannelSessionDb,
            DocumentRepositoryDb,
            DocumentDb,
            DocumentRelationDb,
            DocumentationDb,
            ResourceDb,
            ResourceWriteDb,
            ResourceVersionDb,
            TaskDb,
            TaskExecutionDb,
            TaskExecutionUserDb,
            ToolDb,
            ToolRequestDb,
            FormDb,
            SecretReferenceDb,
            CodingAgentDb,
            CodingAgentRepositoryDb,
            TaskWorkspaceDb,
            UserAccessTokenDb,
            CodingPreferenceDb,
            CodingRunDb,
            CodingTurnDb,
            ToolStateDb,
            TrackerDb,
            TicketRequestDb,
            WorkerDb,
            WorkRequestDb,
            WorkerSessionDb,
            WorkerChatSessionDb,
            WorkerChatMessageDb,
            SkillDb,
            OrgDb,
            SpaceDb,
            UserDb,
            OrgUserRelationDb,
            SpaceUserRelationDb,
        ]

        if (Configuration.EnableLocalAuth) {
            models.push(LocalIdentityDb);
            models.push(OAuthKeysDb);
        }

        return models;
    }

    publicKeys(): Map<WorkforceClient, string> {
        return new Map<WorkforceClient, string>([
            ["workforce-api", Configuration.EncryptionPublicKey],
        ]);

    }

    httpRoutes(auth: RequestHandler, cors: RequestHandler): Record<string, RequestHandler[]> {
        const routes = {
            "/orgs/:orgId/flows": [
                cors,
                auth,
                FlowRouter               
            ],
            "/orgs/:orgId/flows/:flowId/channels/:channelId/inbox": [
                cors,
                auth,
                InboxRouter
            ],
            "/orgs/:orgId/flows/:flowId/channels": [
                cors,
                auth,
                ChannelRouter
            ],
            "/orgs/:orgId/flows/:flowId/documentation": [
                cors,
                auth,
                DocumentationRouter
            ],
            "/orgs/:orgId/flows/:flowId/resources": [
                cors,
                auth,
                ResourceRouter
            ],
            "/orgs/:orgId/flows/:flowId/tasks": [
                cors,
                auth,
                TaskRouter
            ],
            "/orgs/:orgId/flows/:flowId/tools": [
                cors,
                auth,
                ToolRouter
            ],
            "/orgs/:orgId/flows/:flowId/trackers": [
                cors,
                auth,
                TrackerRouter
            ],
            "/orgs/:orgId/forms": [
                cors,
                auth,
                FormRouter
            ],
            "/orgs/:orgId/access-tokens": [
                cors,
                auth,
                UserAccessTokenRouter
            ],
            "/orgs/:orgId/coding-agents": [
                cors,
                auth,
                CodingAgentRouter
            ],
            "/orgs/:orgId/coding-runs": [
                cors,
                auth,
                CodingRunRouter
            ],
            // Machines authenticate with their own device token, checked by the router.
            "/coding-agent": [
                cors,
                Router().get("/workforce-agent.tgz", (_req, res) => res.download(codingAgentPackage)),
                CodingAgentDeviceRouter
            ],
            // Harness sessions authenticate with their session token, checked by the router.
            "/worker-sessions/mcp": [
                cors,
                WorkerSessionMcpRouter
            ],
            "/orgs/:orgId/document-repositories": [
                cors,
                auth,
                DocumentRepositoryRouter
            ],
            "/orgs/:orgId/skills": [
                cors,
                auth,
                SkillRouter
            ],
            "/orgs/:orgId/workers": [
                cors,
                auth,
                WorkerRouter
            ],
            "/orgs/:orgId/credentials": [
                cors,
                auth,
                CredentialRouter
            ],
            "/orgs/:orgId/task-executions": [
                cors,
                auth,
                TaskExecutionRouter
            ],
            "/state-images": [
                cors,
                auth,
                ToolImageRouter
            ],
            "/orgs": [
                cors,
                auth,
                OrgRouter
            ],
            "/users": [
                cors,
                auth,
                UserRouter
            ],
        };

        return routes;
    }

    wsRoutes(authOptions?: AuthOptions): Record<string, expressWs.WebsocketRequestHandler> {
        return {
            "/coding-agent/connect": CodingAgentRelay.agentSocketHandler(),
            "/coding-agent/terminal/:orgId/:agentId": CodingAgentRelay.terminalSocketHandler(authOptions),
            "/watch/task-executions":
                async (ws: WebSocket, req: any) => {
                    await this.watchTaskExecutions(ws, req, authOptions);
                }
        }
    }


    private async watchTaskExecutions(ws: WebSocket, req: Request, authOptions?: AuthOptions): Promise<void> {
        this.logger.info("watching task executions");
        ws.setMaxListeners(2);
        const client = {
            authed: false,
            ws: ws,
        }
        let requestSubscription: any;
        let responseSubscription: any;
        const pingInterval = setInterval(() => {
            ws.ping();
        }, 10000);
        ws.on("message", (message: string) => {
            if (!client.authed) {
                const authMessage: WebhookSocketAuthMessage = JSON.parse(message);
                this.validateAuth(req, authMessage.token, authOptions).then(async (authed) => {
                    const authResult = this.handleAuthResult(authMessage.token, authed, client);
                    if (authed) {
                        const taskExecutionRequests = await SubjectFactory.createSubject<TaskExecutionRequest>({
                            channel: SubjectFactory.TASK_EXECUTION_REQUEST,
                            mode: (Configuration.BrokerMode || "in-memory") as BrokerMode,
                        });
                        const taskExecutionResponses = await SubjectFactory.createSubject<TaskExecutionResponse>({
                            channel: SubjectFactory.TASK_EXECUTION_RESPONSE,
                            mode: (Configuration.BrokerMode || "in-memory") as BrokerMode,
                        });
                        requestSubscription = taskExecutionRequests.subscribe((taskExecution) => {
                            this.logger.debug(`received task execution request: ${JSON.stringify(taskExecution)}`);
                            this.logger.debug(`authResult: ${JSON.stringify(authResult)}`);
                            if (taskExecution.users.includes(authResult.userId)) {
                                client.ws.send(JSON.stringify([taskExecution]));
                            }
                        });
                        responseSubscription = taskExecutionResponses.subscribe((taskExecution) => {
                            if (taskExecution.users.includes(authResult.userId)) {
                                client.ws.send(JSON.stringify([taskExecution]));
                            }
                        });
                    }
                }).catch((err) => {
                    this.handleAuthError(client);
                });
            } else {
                this.logger.info("received unauthenticated message", message);
            }
        });

        ws.on("close", () => {
            if (requestSubscription) {
                requestSubscription.unsubscribe();
            }
            if (responseSubscription) {
                responseSubscription.unsubscribe();
            }
            clearInterval(pingInterval);
        });
    }

    handleAuthResult(token: string, authed: boolean, client: { authed: boolean; ws: WebSocket }): { orgId: string, userId: string } {
        if (authed) {
            this.logger.info("Received authenticated message");
            client.authed = true;
            client.ws.send(
                JSON.stringify({
                    success: true,
                    message: "Auth successful",
                })
            );

            const middleToken = token.split(".")[1];
            const decodedToken = JSON.parse(Buffer.from(middleToken, "base64").toString());
            return { orgId: decodedToken.orgId, userId: decodedToken.sub };
        } else {
            this.logger.info("Auth failed");
            client.ws.send(
                JSON.stringify({
                    success: false,
                    message: "Invalid auth token",
                })
            );
            client.ws.close();
            return { orgId: "", userId: "" };
        }
    }

    private handleAuthError(client: { authed: boolean; ws: WebSocket }) {
        this.logger.error("Error validating auth");
        client.ws?.send(
            JSON.stringify({
                success: false,
                message: "Error validating auth",
            })
        );
        client.ws?.close();
    }

    /*
     * Validates the client's token against the handshake request, so the auth
     * middleware sees the real connection. Without auth options nobody is authenticated.
     */
    private async validateAuth(handshake: Request, token: string, authOptions?: AuthOptions): Promise<boolean> {
        if (!authOptions || !token) {
            return false;
        }
        const request: Request = Object.create(handshake, {
            headers: {
                value: {
                    ...handshake.headers,
                    authorization: `Bearer ${token}`,
                },
            },
        }) as Request;
        return new Promise<boolean>((resolve) => {
            auth(authOptions)(request, request.res!, (err) => {
                if (err) {
                    this.logger.error(`validateAuth() error=${err}`);
                    resolve(false);
                    return;
                }
                this.logger.debug(`validateAuth() token authenticated`);
                resolve(!!request.auth?.payload.sub);
            });
        });
    }
}