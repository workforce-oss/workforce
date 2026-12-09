import { createHash, randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

export type AuthSession = {
    auth: {
        accessToken: string;
        refreshToken: string;
        expiresIn: number;
        tokenType: string;
        issuedAt: Date;
    },
}

export class Auth {
    session: AuthSession | undefined;
    static instance: Auth | undefined;
    issuerUri: string;
    token_endpoint?: string;
    authorization_endpoint?: string;
    client_id: string;
    scope: string;
    state: string = "";
    codeVerifier: string = "";
    context: vscode.ExtensionContext;

    logoutCallBack: (() => void) | undefined;

    private constructor(issuerUri: string, clientId: string, scope: string, context: vscode.ExtensionContext) {
        this.issuerUri = issuerUri;
        this.client_id = clientId;
        this.scope = scope;
        this.context = context;
    }

    GetVsCodeUri(): string {
        return `vscode://${this.context.extension.id}/auth`;
    }

    public setLogoutCallBack(callback: () => void): void {
        this.logoutCallBack = callback;
    }

    private async fetchOpenIdConfiguration(): Promise<void> {
        if (!this.issuerUri) {
            throw new Error("Issuer URI not set");
        }
        if (!this.client_id) {
            throw new Error("Client ID not set");
        }
        if (!this.scope) {
            throw new Error("Scope not set");
        }
        if (this.token_endpoint && this.authorization_endpoint) {
            return;
        }
        const response = await fetch(`${this.issuerUri}/.well-known/openid-configuration`);
        const json = await response.json() as { token_endpoint: string, authorization_endpoint: string };
        this.token_endpoint = json.token_endpoint;
        this.authorization_endpoint = json.authorization_endpoint;
    }



    public async handleRedirect(uri: string, channel: vscode.OutputChannel): Promise<void> {
        const query = new URL(uri).searchParams;
        const code = query.get("code");
        const state = query.get("state");

        if (!code || !state) {
            throw new Error("Invalid code or state");
        }
        if (state !== this.state) {
            throw new Error("Invalid state");
        }

        const tokenUrl = this.token_endpoint;
        const clientId = this.client_id;
        const grantType = "authorization_code";
        const codeVerifier = this.codeVerifier;
        if (!codeVerifier) {
            throw new Error("Code verifier not found");
        }
        const body = new URLSearchParams({
            client_id: clientId, grant_type: grantType, code, redirect_uri: this.GetVsCodeUri(),
            code_verifier: codeVerifier, audience: "workforce-api"
        });

        const headers = {
            "Content-Type": "application/x-www-form-urlencoded"
        };
        if (!tokenUrl) {
            throw new Error("Token URL not set");
        }
        const response = await fetch(tokenUrl, {
            method: "POST",
            headers: headers,
            body: body
        });
        const json = await response.json() as { access_token: string, refresh_token: string, expires_in: number, token_type: string, error: string };
        if (!response.ok || json.error || !json.access_token) {
            channel.appendLine(`Token exchange failed (HTTP ${response.status}).`);
            throw new Error("Could not complete Workforce sign-in.");
        }

        const session: AuthSession = {
            auth: {
                accessToken: json.access_token,
                refreshToken: json.refresh_token,
                expiresIn: json.expires_in,
                tokenType: json.token_type,
                issuedAt: new Date()
            },
        };
        this.session = session;
        await this.context.secrets.store("session", JSON.stringify(session));

    }

    public static init(issuerUri: string, client_id: string, context: vscode.ExtensionContext): void {
        if (!Auth.instance) {
            Auth.instance = new Auth(issuerUri, client_id, "openid", context);
        }
    }

    public static getUserId(): string {
        if (!Auth.instance) {
            throw new Error("Auth not initialized");
        }
        if (!Auth.instance.session) {
            throw new Error("Session not initialized");
        }
        const accessToken = Auth.instance.session.auth.accessToken;
        const payload = accessToken.split(".")[1];
        const json = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
        return json.sub;
    }

    public static async logout(): Promise<void> {
        if (!Auth.instance) {
            throw new Error("Auth not initialized");
        }
        Auth.instance.session = undefined;
        await Auth.instance.context.secrets.delete("session");
        if (Auth.instance.logoutCallBack) {
            Auth.instance.logoutCallBack();
        }
    }

    public static async session(): Promise<AuthSession | undefined> {
        if (!Auth.instance) {
            throw new Error("Auth not initialized");
        }
        if (Auth.instance.session) {
            return Auth.instance.session;
        } else if (!Auth.instance.token_endpoint || !Auth.instance.authorization_endpoint) {
            await Auth.instance.fetchOpenIdConfiguration();
        }

        // check if we have a session in local storage
        const sessionString = await Auth.instance.context.secrets.get("session");
        if (!sessionString) {
            return;
        }
        const session = JSON.parse(sessionString) as AuthSession | undefined;
        if (session) {
            const now = new Date();
            const issuedAt = new Date(session.auth.issuedAt);
            const expiresAt = new Date(issuedAt.getTime() + session.auth.expiresIn * 1000);
            if (now < expiresAt) {
                Auth.instance.session = session;
                return session;
            } else {
                await Auth.logout();
            }
        } else {
            await Auth.logout();
        }
    }


    static async GetAuthUrl(): Promise<string> {
        if (!Auth.instance) {
            throw new Error("Auth not initialized");
        }
        // go to the authorization endpoint to perform authorization code flow
        await Auth.instance.fetchOpenIdConfiguration();
        const codeVerifier = randomBytes(32).toString("base64url");
        Auth.instance.codeVerifier = codeVerifier;
        Auth.instance.state = randomBytes(24).toString("base64url");
        const url = new URL(Auth.instance.authorization_endpoint!);
        const parameters = {
            client_id: Auth.instance.client_id, response_type: "code", scope: Auth.instance.scope,
            redirect_uri: Auth.instance.GetVsCodeUri(), state: Auth.instance.state,
            code_challenge: createHash("sha256").update(codeVerifier).digest("base64url"),
            code_challenge_method: "S256"
        };
        for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, value);
        return url.toString();
    }
}
