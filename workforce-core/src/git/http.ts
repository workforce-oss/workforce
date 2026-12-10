import { spawn } from "child_process";
import { Request, Response, Router } from "express";
import { Readable } from "stream";
import { createGunzip } from "zlib";
import { Configuration } from "../config/configuration.js";
import { Logger } from "../logging/logger.js";
import { isUuid } from "../util/util.js";
import { GitAuthorizationHelper } from "./authorization_helper.js";
import { GitBroker } from "./broker.js";
import { GitRepositoryDb } from "./db.git_repository.js";
import { GitRefUpdate } from "./model.js";
import { GitStorage } from "./storage.js";

type GitService = "git-upload-pack" | "git-receive-pack";

// The commands a push sends come before its pack; a section longer than this isn't a real push.
const MAX_COMMAND_SECTION_BYTES = 1024 * 1024;
const MAX_CGI_HEADER_BYTES = 64 * 1024;
const zeroObject = /^0+$/;

interface PushCommand {
    before: string;
    after: string;
    ref: string;
}

/**
 * Git's smart HTTP protocol, served by git http-backend once Workforce has
 * authenticated the client and checked its organization role. Mounted at
 * /git, without the API's JWT authentication: Git clients send HTTP Basic
 * credentials.
 *
 *   GET  /git/:orgId/:name.git/info/refs?service=git-upload-pack|git-receive-pack
 *   POST /git/:orgId/:name.git/git-upload-pack
 *   POST /git/:orgId/:name.git/git-receive-pack
 */
export class GitHttpHandler {
    private static logger = Logger.getInstance("GitHttpHandler");
    // One push to a repository at a time, so each push's ref changes are its own.
    private static pushes = new Map<string, Promise<void>>();

    static router(): Router {
        const router = Router({ mergeParams: true });
        router.all("/:orgId/:repository/*", (req: Request, res: Response) => {
            this.handle(req, res).catch((err: Error) => {
                this.logger.error(`handle() url=${req.originalUrl} error=${err.message}`);
                if (!res.headersSent) {
                    res.status(500).send("Git request failed");
                } else {
                    res.destroy();
                }
            });
        });
        return router;
    }

    private static async handle(req: Request, res: Response): Promise<void> {
        const orgId = req.params.orgId;
        const repositoryParam = req.params.repository;
        const rest = (req.params as Record<string, string>)[0] ?? "";
        const service = this.service(req.method, rest, req.query.service);
        if (!isUuid(orgId) || !repositoryParam.endsWith(".git") || !service) {
            res.status(404).send("Not Found");
            return;
        }
        const password = GitAuthorizationHelper.basicPassword(req.headers.authorization);
        const userId = password ? await GitAuthorizationHelper.userFor(password, orgId) : undefined;
        if (!userId) {
            res.setHeader("WWW-Authenticate", "Basic realm=\"Workforce\", charset=\"UTF-8\"");
            res.status(401).send("Sign in with a Workforce access token");
            return;
        }
        const repository = await GitRepositoryDb.findOne({
            where: {
                orgId,
                name: repositoryParam.slice(0, -".git".length),
            },
        });
        if (!repository || !(await GitAuthorizationHelper.may(userId, orgId, GitAuthorizationHelper.readRoles))) {
            res.status(404).send("Not Found");
            return;
        }
        const writing = service === "git-receive-pack";
        if (writing && !(await GitAuthorizationHelper.may(userId, orgId, GitAuthorizationHelper.writeRoles))) {
            res.status(403).send("Your role can't push to this repository");
            return;
        }
        if (writing && req.method === "POST") {
            await this.push(req, res, repository, rest, userId);
            return;
        }
        await this.backend(req, res, repository, rest, userId, req, req.headers["content-encoding"]);
    }

    private static service(method: string, rest: string, query: unknown): GitService | undefined {
        if (method === "GET" && rest === "info/refs" && (query === "git-upload-pack" || query === "git-receive-pack")) {
            return query;
        }
        if (method === "POST" && (rest === "git-upload-pack" || rest === "git-receive-pack")) {
            return rest;
        }
        return undefined;
    }

    private static async push(req: Request, res: Response, repository: GitRepositoryDb, rest: string, userId: string): Promise<void> {
        const previous = this.pushes.get(repository.id) ?? Promise.resolve();
        let release = () => undefined as void;
        const current = new Promise<void>((resolve) => {
            release = resolve;
        });
        const queued = previous.then(() => current);
        this.pushes.set(repository.id, queued);
        await previous;
        try {
            let received = 0;
            req.on("data", (chunk: Buffer) => {
                received += chunk.length;
                if (received > Configuration.GitMaxPushBytes) {
                    req.destroy(new Error("push too large"));
                }
            });
            // Git doesn't compress pushes today, but may: read the commands from the inflated stream.
            const body: Readable = req.headers["content-encoding"] === "gzip" ? req.pipe(createGunzip()) : req;
            const { commands, head } = await this.readCommands(body);
            if (received > Configuration.GitMaxPushBytes) {
                res.status(413).send("Push too large");
                return;
            }
            const deletesDefault = commands.some((command) => command.ref === `refs/heads/${repository.defaultBranch}` && zeroObject.test(command.after));
            if (deletesDefault) {
                body.destroy();
                res.status(403).send(`The default branch ${repository.defaultBranch} can't be deleted`);
                return;
            }
            const before = await GitStorage.refs(repository);
            // Published before the response ends, so a client that sees its push finish can rely on Workforce knowing of it.
            await this.backend(req, res, repository, rest, userId, body, undefined, head, async () => {
                const after = await GitStorage.refs(repository);
                const updates = this.changes(before, after);
                if (updates.length) {
                    const pushes = await GitBroker.pushes();
                    pushes.next({
                        orgId: repository.orgId,
                        repositoryId: repository.id,
                        userId,
                        updates,
                        timestamp: Date.now(),
                    });
                }
            });
        } finally {
            release();
            if (this.pushes.get(repository.id) === queued) {
                this.pushes.delete(repository.id);
            }
        }
    }

    /*
     * Reads the pkt-lines before a push's pack: "<old> <new> <ref>" for each
     * ref, ending with a flush packet. Returns them with every byte read, so
     * the whole request can still be passed on. The stream is left paused.
     */
    private static readCommands(body: Readable): Promise<{ commands: PushCommand[], head: Buffer }> {
        return new Promise((resolve, reject) => {
            let head = Buffer.alloc(0);
            const finish = (commands: PushCommand[]) => {
                body.off("data", onData);
                body.off("end", onEnd);
                body.off("error", reject);
                body.pause();
                resolve({ commands, head });
            };
            const onData = (chunk: Buffer) => {
                head = Buffer.concat([head, chunk]);
                const commands = this.parseCommands(head);
                if (commands) {
                    finish(commands);
                } else if (head.length > MAX_COMMAND_SECTION_BYTES) {
                    body.off("data", onData);
                    reject(new Error("push command section too long"));
                }
            };
            const onEnd = () => {
                finish(this.parseCommands(head) ?? []);
            };
            body.on("data", onData);
            body.once("end", onEnd);
            body.once("error", reject);
        });
    }

    // The commands, once the flush packet that ends them has arrived.
    private static parseCommands(data: Buffer): PushCommand[] | undefined {
        const commands: PushCommand[] = [];
        let offset = 0;
        while (offset + 4 <= data.length) {
            const length = parseInt(data.toString("ascii", offset, offset + 4), 16);
            if (Number.isNaN(length)) {
                return [];
            }
            if (length === 0) {
                return commands;
            }
            if (length < 4) {
                return [];
            }
            if (offset + length > data.length) {
                return undefined;
            }
            const line = data.toString("utf8", offset + 4, offset + length).split("\0")[0].trimEnd();
            const [before, after, ref] = line.split(" ");
            if (before && after && ref && !line.startsWith("shallow ") && !line.startsWith("push-cert")) {
                commands.push({ before, after, ref });
            }
            offset += length;
        }
        return undefined;
    }

    private static changes(before: Map<string, string>, after: Map<string, string>): GitRefUpdate[] {
        const updates: GitRefUpdate[] = [];
        for (const [ref, object] of after) {
            if (before.get(ref) !== object) {
                updates.push({ ref, before: before.get(ref), after: object });
            }
        }
        for (const [ref, object] of before) {
            if (!after.has(ref)) {
                updates.push({ ref, before: object });
            }
        }
        return updates;
    }

    /*
     * Runs git http-backend as a CGI program for one request: the request
     * body goes to its input, and its output, headers first, becomes the
     * response. Resolves when it exits, after beforeEnd has run and the
     * response has ended.
     */
    private static backend(
        req: Request,
        res: Response,
        repository: GitRepositoryDb,
        rest: string,
        userId: string,
        body: Readable,
        contentEncoding?: string,
        head?: Buffer,
        beforeEnd?: () => Promise<void>,
    ): Promise<void> {
        return new Promise((resolve, reject) => {
            const env: Record<string, string> = {
                PATH: process.env.PATH ?? "/usr/bin:/bin",
                GIT_PROJECT_ROOT: GitStorage.directory(repository.orgId),
                GIT_HTTP_EXPORT_ALL: "1",
                PATH_INFO: `/${repository.id}.git/${rest}`,
                REQUEST_METHOD: req.method,
                QUERY_STRING: new URLSearchParams(req.query as Record<string, string>).toString(),
                REMOTE_USER: userId,
                REMOTE_ADDR: req.socket.remoteAddress ?? "",
            };
            if (req.headers["content-type"]) {
                env.CONTENT_TYPE = req.headers["content-type"];
            }
            if (contentEncoding) {
                env.HTTP_CONTENT_ENCODING = contentEncoding;
            }
            const protocol = req.headers["git-protocol"];
            if (typeof protocol === "string") {
                env.GIT_PROTOCOL = protocol;
            }
            const child = spawn("git", ["http-backend"], { env });
            child.on("error", (err) => reject(new Error(`git http-backend: ${err.message}`)));
            child.stderr.on("data", (chunk: Buffer) => {
                this.logger.debug(`backend() repositoryId=${repository.id} ${chunk.toString().trimEnd()}`);
            });
            child.stdin.on("error", () => undefined);
            if (req.method === "POST") {
                if (head?.length) {
                    child.stdin.write(head);
                }
                body.pipe(child.stdin);
                body.resume();
            } else {
                child.stdin.end();
            }

            let header = Buffer.alloc(0);
            let headersDone = false;
            child.stdout.on("data", (chunk: Buffer) => {
                if (headersDone) {
                    return;
                }
                header = Buffer.concat([header, chunk]);
                const end = header.indexOf("\r\n\r\n");
                if (end < 0) {
                    if (header.length > MAX_CGI_HEADER_BYTES) {
                        child.kill();
                    }
                    return;
                }
                headersDone = true;
                child.stdout.pause();
                for (const line of header.toString("latin1", 0, end).split("\r\n")) {
                    const colon = line.indexOf(":");
                    if (colon < 0) {
                        continue;
                    }
                    const name = line.slice(0, colon).trim();
                    const value = line.slice(colon + 1).trim();
                    if (name.toLowerCase() === "status") {
                        res.status(parseInt(value, 10) || 500);
                    } else {
                        res.setHeader(name, value);
                    }
                }
                res.write(header.subarray(end + 4));
                child.stdout.pipe(res, { end: false });
                child.stdout.resume();
            });
            child.on("close", (code) => {
                if (!headersDone) {
                    if (!res.headersSent) {
                        res.status(500).send("Git request failed");
                    }
                    reject(new Error(`git http-backend exited with ${code} before responding`));
                    return;
                }
                (beforeEnd ?? (() => Promise.resolve()))()
                    .catch((err: Error) => {
                        this.logger.error(`backend() repositoryId=${repository.id} error=${err.message}`);
                    })
                    .finally(() => {
                        res.end();
                        resolve();
                    });
            });
        });
    }
}

export const GitHttpRouter: Router = GitHttpHandler.router();
