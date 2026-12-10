import { execFile } from "child_process";
import { promisify } from "util";

const execute = promisify(execFile);

/**
 * Lets Git authenticate to the Workforce server with the machine's device
 * token: workforce-agent is the Git credential helper for that server only,
 * in the checkouts of Workforce repositories. The token stays in the
 * registration file, never in a remote URL or a Git config file.
 */
export class GitCredentials {
    // The scheme, host and port Git credentials are matched on.
    static origin(server: string): string {
        return new URL(server).origin;
    }

    static isWorkforceUrl(url: string, server: string): boolean {
        try {
            return new URL(url).origin === this.origin(server);
        } catch {
            return false;
        }
    }

    // A shell command Git runs as the helper, with the registration this agent uses.
    static helperCommand(config: string): string {
        return `!${[process.execPath, process.argv[1], "credential", "--config", config].map(quote).join(" ")}`;
    }

    // Git options for one command that use only this helper for the server.
    static options(server: string, config: string): string[] {
        const key = `credential.${this.origin(server)}.helper`;
        return ["-c", `${key}=`, "-c", `${key}=${this.helperCommand(config)}`];
    }

    // Makes the helper the only one for the server in a checkout.
    static async configure(path: string, server: string, config: string): Promise<void> {
        const key = `credential.${this.origin(server)}.helper`;
        await execute("git", ["-C", path, "config", "--replace-all", key, ""]);
        await execute("git", ["-C", path, "config", "--add", key, this.helperCommand(config)]);
    }

    /**
     * Answers Git's credential "get" request: the device token for the
     * Workforce server, nothing for any other host.
     */
    static answer(request: string, server: string, token: string): string {
        const fields = new Map<string, string>();
        for (const line of request.split("\n")) {
            const equals = line.indexOf("=");
            if (equals > 0) {
                fields.set(line.slice(0, equals), line.slice(equals + 1));
            }
        }
        const url = new URL(server);
        if (fields.get("protocol") !== url.protocol.replace(/:$/, "") || fields.get("host") !== url.host) {
            return "";
        }
        return `username=workforce-agent\npassword=${token}\n`;
    }
}

function quote(value: string): string {
    return `'${value.replace(/'/g, "'\\''")}'`;
}
