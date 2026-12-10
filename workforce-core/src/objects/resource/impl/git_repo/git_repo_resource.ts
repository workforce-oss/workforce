import { randomUUID } from "crypto";
import { Subscription } from "rxjs";
import { GitBroker } from "../../../../git/broker.js";
import { GitRepositoryDb } from "../../../../git/db.git_repository.js";
import { GitPushEvent } from "../../../../git/model.js";
import { Logger } from "../../../../logging/logger.js";
import { VariablesSchema } from "../../../base/variables_schema.js";
import { Resource } from "../../base.js";
import { ResourceConfig, ResourceObject, ResourceVersion, WriteRequest } from "../../model.js";
import { gitActorFor } from "./git_actor.js";
import { GitRepoResourceMetadata } from "./git_repo_resource_metadata.js";

/**
 * Files in a Workforce repository. A push that changes a matching file on
 * the branch is a new version of that file; writing commits a file to the
 * branch as the task's worker.
 */
export class GitRepoResource extends Resource {
    logger = Logger.getInstance("GitRepoResource");
    private subscription?: Subscription;

    constructor(config: ResourceConfig, onFailure: (objectId: string, error: string) => void) {
        super(config, onFailure);
        GitBroker.pushes().then((pushes) => {
            this.subscription = pushes.subscribe((event) => {
                this.handlePush(event).catch((err: Error) => {
                    this.logger.error(`handlePush() resourceId=${config.id} error=${err.message}`);
                });
            });
        }).catch((err: Error) => {
            this.logger.error(`constructor() resourceId=${config.id} error=${err.message}`);
            onFailure(config.id!, "error listening for pushes");
        });
    }

    static defaultConfig(orgId: string): ResourceConfig {
        return GitRepoResourceMetadata.defaultConfig(orgId);
    }

    static variablesSchema(): VariablesSchema {
        return GitRepoResourceMetadata.variablesSchema();
    }

    private get repositoryName(): string {
        return this.config.variables?.repository as string;
    }

    private get pathTemplate(): string {
        const template = this.config.variables?.path_template;
        return typeof template === "string" && template ? template : "{{filename}}";
    }

    private async repository(): Promise<GitRepositoryDb | null> {
        return GitRepositoryDb.findOne({
            where: {
                orgId: this.config.orgId,
                name: this.repositoryName,
            },
        });
    }

    private async branch(repository?: GitRepositoryDb | null): Promise<string> {
        const branch = this.config.variables?.branch;
        if (typeof branch === "string" && branch) {
            return branch;
        }
        return (repository ?? await this.repository())?.defaultBranch ?? "main";
    }

    // Whether a path is one of this resource's files.
    matches(path: string): boolean {
        const pattern = this.pathTemplate
            .split("{{filename}}")
            .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join("[^/]+");
        return new RegExp(`^${pattern}$`).test(path);
    }

    async handlePush(event: GitPushEvent): Promise<void> {
        if (event.orgId !== this.config.orgId || event.resourceId === this.config.id) {
            return;
        }
        const repository = await this.repository();
        if (repository?.id !== event.repositoryId) {
            return;
        }
        const ref = `refs/heads/${await this.branch(repository)}`;
        const update = event.updates.find((candidate) => candidate.ref === ref && candidate.after);
        if (!update) {
            return;
        }
        const files = await GitBroker.call<string[]>({
            op: "changedFiles",
            orgId: this.config.orgId,
            repository: this.repositoryName,
            actor: { resourceId: this.config.id },
            before: update.before,
            after: update.after!,
        });
        for (const path of files.filter((file) => this.matches(file))) {
            this.versions.next({
                resourceId: this.config.id!,
                eventId: randomUUID(),
                versionId: update.after!,
                timestamp: event.timestamp,
                objectNames: [path],
                metadata: {
                    commit: update.after,
                    ref,
                    timestamp: event.timestamp,
                    // The person who pushed takes part in the task it triggers.
                    ...(event.userId ? { users: [event.userId] } : {}),
                },
            });
        }
    }

    async fetchObject(resourceVersion: ResourceVersion): Promise<ResourceObject> {
        const path = resourceVersion.objectNames?.[0];
        if (!path) {
            throw new Error(`GitRepoResource.fetchObject() resourceId=${this.config.id} version has no file`);
        }
        const commit = (resourceVersion.metadata?.commit as string | undefined) ?? await this.branch();
        const content = await GitBroker.call<string | undefined>({
            op: "readFile",
            orgId: this.config.orgId,
            repository: this.repositoryName,
            actor: { resourceId: this.config.id },
            commit,
            path,
        });
        if (content === undefined) {
            throw new Error(`GitRepoResource.fetchObject() ${this.repositoryName} has no ${path} at ${commit}`);
        }
        return {
            name: path,
            content,
            metadata: resourceVersion.metadata,
        };
    }

    async write(writeRequest: WriteRequest): Promise<void> {
        const data = writeRequest.data as Record<string, unknown>;
        const name = data.name;
        if (typeof name !== "string" || !name || typeof data.content !== "string") {
            throw new Error(`GitRepoResource.write() resourceId=${this.config.id} needs a file name and content`);
        }
        // A template naming one file fills {{filename}}; one that names a fixed path writes there.
        const path = this.pathTemplate.includes("{{filename}}") ? this.pathTemplate.replace("{{filename}}", name) : this.pathTemplate;
        await GitBroker.call({
            op: "writeFile",
            orgId: this.config.orgId,
            repository: this.repositoryName,
            actor: await gitActorFor(this.config.id!, writeRequest.taskExecutionId),
            branch: await this.branch(),
            path,
            content: data.content,
            message: writeRequest.message || `Update ${path}`,
        });
    }

    async refresh(): Promise<void> {
        // Pushes arrive as events.
    }

    async latestVersion(): Promise<ResourceVersion> {
        const latest = await super.latestVersion();
        return latest?.objectNames?.length ? latest : {} as ResourceVersion;
    }

    public destroy(): Promise<void> {
        this.subscription?.unsubscribe();
        return Promise.resolve();
    }

    public validateObject(objectArray: unknown, isToolOutput?: boolean): Promise<boolean> {
        if (typeof this.repositoryName !== "string" || !this.repositoryName) {
            return Promise.resolve(false);
        }
        return super.validateObject(objectArray, isToolOutput);
    }
}
