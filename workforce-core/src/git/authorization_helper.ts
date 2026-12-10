import { CodingAgentAuthorizationHelper } from "../coding_agent/authorization_helper.js";
import { UserAccessTokenHelper } from "../identity/access_token_helper.js";
import { AuthorizationHelper } from "../identity/authorization_helper.js";
import { workerRoles } from "../identity/model.js";

/**
 * Authenticates Git clients, which send HTTP Basic credentials: the password
 * is a personal access token or a machine's device token. A machine acts
 * for its owner.
 */
export class GitAuthorizationHelper {
    static readonly readRoles: string[] = [...workerRoles];
    static readonly writeRoles = ["admin", "maintainer", "developer"];
    static readonly adminRoles = ["admin"];

    static basicPassword(authorization?: string): string | undefined {
        const match = /^Basic ([A-Za-z0-9+/=]+)$/.exec(authorization ?? "");
        if (!match) {
            return undefined;
        }
        const decoded = Buffer.from(match[1], "base64").toString("utf8");
        const colon = decoded.indexOf(":");
        const password = colon >= 0 ? decoded.slice(colon + 1) : "";
        return password || undefined;
    }

    // The user a credential acts for in an organization.
    static async userFor(password: string, orgId: string): Promise<string | undefined> {
        if (password.startsWith(UserAccessTokenHelper.prefix)) {
            return UserAccessTokenHelper.findUser(password, orgId);
        }
        const agent = await CodingAgentAuthorizationHelper.findDevice(password);
        if (agent?.orgId !== orgId) {
            return undefined;
        }
        return agent.userId;
    }

    static async may(userId: string, orgId: string, roles: string[]): Promise<boolean> {
        return AuthorizationHelper.hasOrgRoles(roles, userId, orgId);
    }
}
