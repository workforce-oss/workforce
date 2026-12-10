import { GitCredentials } from "../git_credentials.js";
import { RegistrationFile } from "../registration.js";

export interface CredentialOptions {
    config?: string;
}

/**
 * Git's credential helper protocol: Git runs this with get, store or erase
 * and the request on standard input. Only get answers, and only for the
 * Workforce server.
 */
export async function credential(action: string, options: CredentialOptions): Promise<void> {
    const input = await new Promise<string>((resolve, reject) => {
        let text = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (chunk: string) => {
            text += chunk;
        });
        process.stdin.once("end", () => resolve(text));
        process.stdin.once("error", reject);
    });
    if (action !== "get") {
        return;
    }
    const registration = await RegistrationFile.read(RegistrationFile.path(options.config));
    process.stdout.write(GitCredentials.answer(input, registration.server, registration.token));
}
