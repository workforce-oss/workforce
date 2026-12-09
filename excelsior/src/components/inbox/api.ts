import { Auth } from "workforce-ui-core";

export const base = process.env.REACT_APP_WORKFORCE_API_URL || (process.env.NODE_ENV === "development" ? "http://localhost:8084/workforce-api" : "/workforce-api");
export const authUrl = process.env.REACT_APP_WORKFORCE_AUTH_URL || new URL(base, window.location.origin).origin + "/insecure";
Auth.init(authUrl, "workforce-ui");
let signingIn: ReturnType<typeof Auth.session> | undefined;
const recoveryKey = "excelsior.reauth";

export class SignInRequired extends Error {
    constructor() { super("Your Workforce session was rejected. Sign in again to open your inbox."); }
}

export function signInAgain() {
    Auth.clearSession();
    sessionStorage.removeItem(recoveryKey);
    window.location.reload();
}

export async function accessToken(): Promise<string> {
    signingIn ??= Auth.session().finally(() => { signingIn = undefined; });
    const session = await signingIn;
    if (!session) throw new Error("Sign in to access the inbox.");
    return session.auth.accessToken;
}

export async function call<T>(path: string, options: { body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
    const token = await accessToken();
    const request = (bearer: string) => fetch(base.replace(/\/$/, "") + path, { method: options.body ? "POST" : "GET",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + bearer },
        body: options.body ? JSON.stringify(options.body) : undefined, signal: options.signal, cache: "no-store", redirect: "error" });
    let response = await request(token);
    // Every Excelsior landing view loads organizations first. Recover a rejected saved
    // session there, once per sign-in attempt, before the user has entered any work.
    const opening = path === "/orgs" && !options.body;
    if (response.status === 401 && opening && !options.signal?.aborted &&
        !sessionStorage.getItem(recoveryKey) && Auth.clearSession(token)) {
        sessionStorage.setItem(recoveryKey, "1");
        response = await request(await accessToken());
    }
    if (response.status === 401) throw new SignInRequired();
    if (opening && response.ok) sessionStorage.removeItem(recoveryKey);
    if (!response.ok) {
        const detail = await response.json().catch(() => ({}));
        throw new Error(detail.message || ("Workforce request failed (" + response.status + ")."));
    }
    return response.json();
}
