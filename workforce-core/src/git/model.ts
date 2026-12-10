/*
 * A Git repository Workforce hosts for an organization. Its data is a bare
 * repository that only the Git component reads and writes.
 */
export interface GitRepository {
    id: string;
    orgId: string;
    name: string;
    description?: string;
    defaultBranch: string;
    // Where Git clients clone and push it, over HTTP.
    cloneUrl: string;
    createdAt?: number;
}

export interface GitRepositoryRequest {
    name: string;
    description?: string;
    defaultBranch?: string;
}

/*
 * A branch or tag a push changed. before is missing for a new ref, after
 * for a deleted one.
 */
export interface GitRefUpdate {
    ref: string;
    before?: string;
    after?: string;
}

export interface GitPushEvent {
    orgId: string;
    repositoryId: string;
    // The user who pushed: a person, or a machine's owner.
    userId: string;
    updates: GitRefUpdate[];
    timestamp: number;
}
