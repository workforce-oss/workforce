import expressWs from "express-ws";
import { RequestHandler } from "express";
import { ModelCtor } from "sequelize-typescript";
import { CodingAgentDb, CodingAgentRepositoryDb, GitHttpRouter, GitRepositoryDb, GitRepositoryRouter, OrgDb, OrgUserRelationDb, SpaceDb, SpaceUserRelationDb, UserAccessTokenDb, UserDb, WorkforceClient } from "workforce-core";
import { BaseComponent } from "../base.js";
import { WorkforceComponent } from "../model.js";

/**
 * Hosts the organization's Git repositories: Git over HTTP and the
 * repository API. Repository data is on this component's volume, so a
 * deployment runs one instance of it.
 */
export class GitApiComponent extends BaseComponent {
    constructor(componentName: WorkforceComponent) {
        super(componentName);
    }

    async init(_app: expressWs.WithWebsocketMethod): Promise<void> {
        this.logger.info(`${this.componentName} is ready`);
    }

    dbModels(): ModelCtor[] {
        return [
            OrgDb,
            SpaceDb,
            UserDb,
            OrgUserRelationDb,
            SpaceUserRelationDb,
            CodingAgentDb,
            CodingAgentRepositoryDb,
            UserAccessTokenDb,
            GitRepositoryDb,
        ];
    }

    publicKeys(): Map<WorkforceClient, string> {
        return new Map<WorkforceClient, string>();
    }

    httpRoutes(auth: RequestHandler, cors: RequestHandler): Record<string, RequestHandler[]> {
        return {
            // Git clients authenticate with HTTP Basic credentials, checked by the router.
            "/git": [
                GitHttpRouter,
            ],
            "/orgs/:orgId/git-repositories": [
                cors,
                auth,
                GitRepositoryRouter,
            ],
        };
    }

    wsRoutes(): Record<string, expressWs.WebsocketRequestHandler> {
        return {};
    }
}
