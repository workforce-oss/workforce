import { WorkforceAPIClient } from "workforce-api-client";
import { Auth } from "workforce-ui-core";
import { create } from "zustand";
import { workforceAuthUrl, workforceBasePath, workforceSocketUrl, workforceUrl } from "../config";

export type SessionState = {
    userId?: string;
    // Increments whenever the API client is re-initialized with a new token.
    apiVersion: number;
    error?: string;
    signIn: () => Promise<void>;
    signOut: () => Promise<void>;
};

let signingIn: Promise<void> | undefined;
let refreshing: Promise<void> | undefined;

const initClient = (accessToken: string): void => {
    WorkforceAPIClient.init({
        accessToken,
        basePath: workforceBasePath,
        baseUrl: workforceUrl,
        baseSocketUrl: workforceSocketUrl,
        unauthorizedCallBack,
    });
};

const unauthorizedCallBack = (): void => {
    refreshing ??= Auth.refreshToken()
        .then(() => Auth.session())
        .then((session) => {
            WorkforceAPIClient.setAccessToken(session.auth.accessToken);
            initClient(session.auth.accessToken);
            sessionStore.setState((state) => ({
                userId: Auth.getUserId(),
                apiVersion: state.apiVersion + 1,
            }));
        })
        .catch(() => {
            console.error("Error refreshing token");
        })
        .finally(() => {
            refreshing = undefined;
        });
};

export const sessionStore = create<SessionState>()((set, get) => ({
    userId: undefined,
    apiVersion: 0,
    error: undefined,
    signIn: async () => {
        if (get().userId) {
            return;
        }
        signingIn ??= (async () => {
            try {
                Auth.init(workforceAuthUrl, "workforce-ui");
                const session = await Auth.session();
                initClient(session.auth.accessToken);
                set({
                    userId: Auth.getUserId(),
                    apiVersion: get().apiVersion + 1,
                    error: undefined,
                });
            } catch (e) {
                set({ error: e instanceof Error ? e.message : String(e) });
            } finally {
                signingIn = undefined;
            }
        })();
        return signingIn;
    },
    signOut: async () => {
        Auth.init(workforceAuthUrl, "workforce-ui");
        // Come back to the workspace home, which starts a fresh sign-in.
        await Auth.signOut(window.location.origin + window.location.pathname);
    },
}));
