import { Subject } from "rxjs";
import { Configuration } from "../config/configuration.js";
import { BrokerMode, SubjectFactory } from "../manager/impl/subject_factory.js";
import { GitPullRequestEvent, GitPushEvent } from "./model.js";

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

    private static defaultMode(): BrokerMode {
        return (Configuration.BrokerMode || "in-memory") as BrokerMode;
    }
}
