import yaml from "js-yaml";
import { GitCiJob } from "./model.js";

const MAX_JOBS = 50;
const MAX_BRANCHES = 50;
const DEFAULT_TIMEOUT_MINUTES = 30;
const MAX_TIMEOUT_MINUTES = 120;
const MAX_RUN_LENGTH = 64 * 1024;
const MAX_ENV = 50;
const MAX_ENV_VALUE_LENGTH = 4096;
const MAX_TAGS = 20;
const jobName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const envName = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
// As machines are tagged.
const tagPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const branchPattern = /^[A-Za-z0-9*][A-Za-z0-9._/*-]{0,199}$/;

/**
 * A repository's jobs, from .workforce/ci.yaml:
 *
 *   jobs:
 *     build:
 *       on: [pull_request]
 *       run: |
 *         npm ci
 *         npm test
 *       required: true
 *     deploy:
 *       on:
 *         push: [main]
 *       tags: [production]
 *       env:
 *         TARGET: production
 *       run: ./scripts/deploy.sh
 *       timeout_minutes: 45
 *
 * A job runs on a machine that has the repository and all of its tags. The
 * machine reads run and env from the commit it checks out, never from
 * Workforce.
 */
export class GitCiConfig {
    static readonly path = ".workforce/ci.yaml";

    // The jobs in the file. Throws a GitCiConfigError saying what's wrong with it.
    static parse(text: string): GitCiJob[] {
        let document: unknown;
        try {
            document = yaml.load(text);
        } catch (error) {
            throw new GitCiConfigError(`${this.path} isn't valid YAML: ${(error as Error).message}`);
        }
        const jobs = (document as { jobs?: unknown } | undefined)?.jobs;
        if (!jobs || typeof jobs !== "object" || Array.isArray(jobs)) {
            throw new GitCiConfigError(`${this.path} needs a jobs map`);
        }
        const entries = Object.entries(jobs as Record<string, unknown>);
        if (entries.length > MAX_JOBS) {
            throw new GitCiConfigError(`${this.path} has more than ${MAX_JOBS} jobs`);
        }
        return entries.map(([name, job]) => this.job(name, job));
    }

    // Whether a value can tag a machine or a job.
    static isTag(value: unknown): value is string {
        return typeof value === "string" && tagPattern.test(value);
    }

    // Whether a branch matches a pattern, where * matches anything.
    static matches(pattern: string, branch: string): boolean {
        const expression = pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\/]/g, "\\$&")).join(".*");
        return new RegExp(`^${expression}$`).test(branch);
    }

    /*
     * The jobs that must pass before a pull request merges into a branch,
     * from ci.yaml at that branch, so a pull request can't drop its own.
     */
    static requiredFor(jobs: GitCiJob[], targetBranch: string): GitCiJob[] {
        return this.jobsFor(jobs, "pull_request", targetBranch).filter((job) => job.required);
    }

    // The jobs a push to a branch, or a pull request into one, starts.
    static jobsFor(jobs: GitCiJob[], trigger: "push" | "pull_request", branch: string): GitCiJob[] {
        return jobs.filter((job) => {
            const patterns = trigger === "push" ? job.push : job.pullRequest;
            return patterns?.some((pattern) => this.matches(pattern, branch)) ?? false;
        });
    }

    private static job(name: string, value: unknown): GitCiJob {
        if (!jobName.test(name)) {
            throw new GitCiConfigError(`Job ${name}: name it with letters, digits, '.', '_' and '-'`);
        }
        if (!value || typeof value !== "object" || Array.isArray(value)) {
            throw new GitCiConfigError(`Job ${name} needs on and run`);
        }
        const job = value as { on?: unknown, run?: unknown, env?: unknown, tags?: unknown, timeout_minutes?: unknown, required?: unknown };
        if (typeof job.run !== "string" || !job.run.trim() || job.run.length > MAX_RUN_LENGTH) {
            throw new GitCiConfigError(`Job ${name} needs run: the script to run, of up to ${MAX_RUN_LENGTH} characters`);
        }
        const timeout = job.timeout_minutes ?? DEFAULT_TIMEOUT_MINUTES;
        if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT_MINUTES) {
            throw new GitCiConfigError(`Job ${name}: timeout_minutes is a whole number from 1 to ${MAX_TIMEOUT_MINUTES}`);
        }
        const parsed: GitCiJob = {
            name,
            run: job.run,
            timeoutMinutes: timeout,
        };
        if (job.env !== undefined) {
            parsed.env = this.env(name, job.env);
        }
        if (job.tags !== undefined) {
            parsed.tags = this.tags(name, job.tags);
        }
        const triggers = this.triggers(name, job.on);
        if (triggers.pullRequest) {
            parsed.pullRequest = triggers.pullRequest;
        }
        if (triggers.push) {
            parsed.push = triggers.push;
        }
        if (job.required !== undefined && typeof job.required !== "boolean") {
            throw new GitCiConfigError(`Job ${name}: required is true or false`);
        }
        if (job.required) {
            if (!parsed.pullRequest) {
                throw new GitCiConfigError(`Job ${name}: only a pull_request job can be required`);
            }
            parsed.required = true;
        }
        return parsed;
    }

    /*
     * on: [pull_request, push] with every branch, or a map naming branches:
     * { pull_request: [main], push: [main] }. pull_request without branches
     * means pull requests into any branch; push needs its branches.
     */
    private static triggers(name: string, on: unknown): { pullRequest?: string[], push?: string[] } {
        if (on === "pull_request") {
            return { pullRequest: ["*"] };
        }
        if (Array.isArray(on)) {
            if (on.some((trigger) => trigger !== "pull_request")) {
                throw new GitCiConfigError(`Job ${name}: list only pull_request in on, and name a push's branches as push: [branches]`);
            }
            return on.length ? { pullRequest: ["*"] } : {};
        }
        if (!on || typeof on !== "object") {
            throw new GitCiConfigError(`Job ${name} needs on: pull_request, push or both`);
        }
        const map = on as Record<string, unknown>;
        const unknown = Object.keys(map).find((key) => key !== "pull_request" && key !== "push");
        if (unknown) {
            throw new GitCiConfigError(`Job ${name}: on has no trigger ${unknown}`);
        }
        const triggers: { pullRequest?: string[], push?: string[] } = {};
        if ("pull_request" in map) {
            triggers.pullRequest = map.pull_request === null || map.pull_request === true ? ["*"] : this.branches(name, "pull_request", map.pull_request);
        }
        if ("push" in map) {
            triggers.push = this.branches(name, "push", map.push);
        }
        if (!triggers.pullRequest && !triggers.push) {
            throw new GitCiConfigError(`Job ${name} needs on: pull_request, push or both`);
        }
        return triggers;
    }

    private static env(name: string, value: unknown): Record<string, string> {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
            throw new GitCiConfigError(`Job ${name}: env maps variable names to values`);
        }
        const entries = Object.entries(value as Record<string, unknown>);
        if (entries.length > MAX_ENV) {
            throw new GitCiConfigError(`Job ${name}: env has more than ${MAX_ENV} variables`);
        }
        const env: Record<string, string> = {};
        for (const [key, entry] of entries) {
            if (!envName.test(key)) {
                throw new GitCiConfigError(`Job ${name}: env variable ${key} needs a name of letters, digits and '_'`);
            }
            if ((typeof entry !== "string" && typeof entry !== "number" && typeof entry !== "boolean") || String(entry).length > MAX_ENV_VALUE_LENGTH) {
                throw new GitCiConfigError(`Job ${name}: env variable ${key} needs a value of up to ${MAX_ENV_VALUE_LENGTH} characters`);
            }
            env[key] = String(entry);
        }
        return env;
    }

    private static tags(name: string, value: unknown): string[] {
        const list = typeof value === "string" ? [value] : value;
        if (!Array.isArray(list) || list.length > MAX_TAGS || !list.every((tag) => this.isTag(tag))) {
            throw new GitCiConfigError(`Job ${name}: tags takes a list of up to ${MAX_TAGS} tags of letters, digits, '.', '_' and '-'`);
        }
        return [...new Set(list)];
    }

    private static branches(name: string, trigger: string, value: unknown): string[] {
        const list = typeof value === "string" ? [value] : value;
        if (!Array.isArray(list) || !list.length || list.length > MAX_BRANCHES || !list.every((branch) => typeof branch === "string" && branchPattern.test(branch))) {
            throw new GitCiConfigError(`Job ${name}: ${trigger} takes a list of branches, such as [main]`);
        }
        return list as string[];
    }
}

// A ci.yaml that can't be used; its message says why.
export class GitCiConfigError extends Error {
}
