import expressWs from "express-ws";
import { RequestHandler } from "express";
import { ModelCtor } from "sequelize-typescript";
import { CheckManager, GitCheckRunDb, GitCheckRunRouter, GitHttpRouter, GitPullRequestCommentDb, GitPullRequestDb, GitPullRequestReviewDb, GitPullRequestRouter, GitRepositoryDb, GitRepositoryRouter, GitRequestHandler, PullRequestManager, OrgDb, OrgUserRelationDb, SpaceDb, SpaceUserRelationDb, UserAccessTokenDb, UserDb, WorkforceClient } from "workforce-core";
import { BaseComponent } from "../base.js";
import { EngineComponent } from "./engine.js";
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
        // Pushes update and merge pull requests.
        await PullRequestManager.listen();
        // Pushes and pull requests start check runs, which machines run.
        await CheckManager.listen();
        // Resources in other processes read and write repositories through this component.
        await GitRequestHandler.serve();
        this.logger.info(`${this.componentName} is ready`);
    }

    // Pull requests and comments can be written by a task's worker, which brings in most of the schema: use the engine's.
    dbModels(): ModelCtor[] {
        const models = new EngineComponent("workforce-engine").dbModels();
        const own = [
            UserAccessTokenDb,
            GitRepositoryDb,
            GitPullRequestDb,
            GitPullRequestCommentDb,
            GitPullRequestReviewDb,
            GitCheckRunDb,
        ];
        return [...models, ...own.filter((model) => !models.includes(model))];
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
            "/orgs/:orgId/git-repositories/:repositoryId/check-runs": [
                cors,
                auth,
                GitCheckRunRouter,
            ],
            "/orgs/:orgId/git-repositories/:repositoryId/pull-requests": [
                cors,
                auth,
                GitPullRequestRouter,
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
