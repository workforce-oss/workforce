import { randomUUID } from "crypto";
import { Subject } from "rxjs";
import { Configuration } from "../config/configuration.js";
import { BrokerMode, SubjectFactory } from "../manager/impl/subject_factory.js";
import { GitCheckRunEvent, GitPullRequestEvent, GitPushEvent, GitRequest, GitResponse } from "./model.js";

const REQUEST_TIMEOUT_MS = 60_000;

// A GitRequest before its request id is added.
type GitRequestBody = GitRequest extends infer R ? R extends GitRequest ? Omit<R, "requestId"> : never : never;

/**
 * Git events. The Git component publishes them; resources and pull requests,
 * which may run in another process, listen.
 */
export class GitBroker {
    static async pushes(mode?: BrokerMode): Promise<Subject<GitPushEvent>> {
        return SubjectFactory.createSubject<GitPushEvent>({
            channel: SubjectFactory.GIT_PUSH,
            mode: mode ?? this.defaultMode(),
        });
    }

    static async pullRequests(mode?: BrokerMode): Promise<Subject<GitPullRequestEvent>> {
        return SubjectFactory.createSubject<GitPullRequestEvent>({
            channel: SubjectFactory.GIT_PULL_REQUEST,
            mode: mode ?? this.defaultMode(),
        });
    }

    static async checkRuns(mode?: BrokerMode): Promise<Subject<GitCheckRunEvent>> {
        return SubjectFactory.createSubject<GitCheckRunEvent>({
            channel: SubjectFactory.GIT_CHECK_RUN,
            mode: mode ?? this.defaultMode(),
        });
    }

    static async requests(mode?: BrokerMode): Promise<Subject<GitRequest>> {
        return SubjectFactory.createSubject<GitRequest>({
            channel: SubjectFactory.GIT_REQUEST,
            mode: mode ?? this.defaultMode(),
        });
    }

    static async responses(mode?: BrokerMode): Promise<Subject<GitResponse>> {
        return SubjectFactory.createSubject<GitResponse>({
            channel: SubjectFactory.GIT_RESPONSE,
            mode: mode ?? this.defaultMode(),
        });
    }

    /**
     * Asks the Git component to do something with a repository and waits
     * for its answer. Throws its error, or when it doesn't answer.
     */
    static async call<T>(request: GitRequestBody, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
        const requestId = randomUUID();
        const requests = await this.requests();
        const responses = await this.responses();
        return new Promise<T>((resolve, reject) => {
            const timer = setTimeout(() => {
                subscription.unsubscribe();
                reject(new Error(`GitBroker.call() op=${request.op} repository=${request.repository} got no answer from the Git component`));
            }, timeoutMs);
            const subscription = responses.subscribe((response) => {
                if (response.requestId !== requestId) {
                    return;
                }
                clearTimeout(timer);
                subscription.unsubscribe();
                if (response.ok) {
                    resolve(response.result as T);
                } else {
                    reject(new Error(response.error ?? "The Git component failed"));
                }
            });
            requests.next({ ...request, requestId } as GitRequest);
        });
    }

    private static defaultMode(): BrokerMode {
        return (Configuration.BrokerMode || "in-memory") as BrokerMode;
    }
}
