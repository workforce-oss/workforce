import { useEffect } from "react";
import { workforceAuthUrl } from "../../config";
import { alertClass, inputClass, linkClass, primaryButtonClass } from "../_layout/classes";

const loopbackHosts = ["localhost", "127.0.0.1", "[::1]"];

// A personal server has one browser session even if the user bookmarks another
// spelling of its loopback address. Start a new PKCE exchange on the login origin
// so the callback and its verifier stay in the same browser storage.
const localExcelsiorHome = (redirect: string | null, home: string): string | undefined => {
    if (!redirect) {
        return undefined;
    }
    let callback: URL;
    try {
        callback = new URL(redirect);
    } catch {
        return undefined;
    }
    const here = window.location;
    const sameServer = callback.protocol === here.protocol && callback.port === here.port;
    const bothLoopback = loopbackHosts.includes(callback.hostname) && loopbackHosts.includes(here.hostname);
    const samePath = callback.pathname.replace(/\/$/, "") === home.replace(/\/$/, "");
    if (callback.origin === here.origin || !sameServer || !bothLoopback || !samePath) {
        return undefined;
    }
    const url = new URL(home, here.origin);
    url.search = callback.search;
    url.hash = callback.hash;
    return url.href;
};

export const SignInComponent = () => {
    const params = new URLSearchParams(window.location.search);
    const state = params.get("state");
    const error = params.get("error");
    // A bookmark needs a fresh authorization request with a verifier and a return URL.
    const home = window.location.pathname.replace(/\/login\/?$/, "/");
    const canonicalHome = localExcelsiorHome(params.get("redirect_uri"), home);
    const showForm = !canonicalHome && error !== "expired" && !!state;

    useEffect(() => {
        document.title = "Sign in · Excelsior";
        if (canonicalHome) {
            window.location.replace(canonicalHome);
        } else if (!state && !error) {
            window.location.replace(home);
        }
    }, [state, error, home, canonicalHome]);

    return (
        <main className="grid min-h-[100dvh] w-full place-items-center bg-bg-200 p-6 text-text-100">
            <section aria-labelledby="sign-in-title" className="w-full max-w-[27rem] rounded-xl border border-border-100 bg-bg-100 p-[clamp(24px,5vw,48px)] shadow-lg">
                <div className="mb-6 border-b border-border-100 pb-5 font-excelsior text-2xl italic text-accent-main-000">Excelsior</div>
                <h1 id="sign-in-title" className="mb-1.5 font-excelsior text-4xl">Sign in</h1>
                {showForm ? (
                    <>
                        <p className="text-text-400">Use your Workforce account to continue.</p>
                        <form action={workforceAuthUrl.replace(/\/$/, "") + "/login"} method="post" className="mt-6 grid">
                            <input type="hidden" name="state" value={state ?? ""} />
                            <input type="hidden" name="login_view" value="excelsior" />
                            <label htmlFor="username" className="mb-1 font-semibold">Username</label>
                            <input
                                id="username"
                                name="username"
                                autoComplete="username"
                                autoCapitalize="none"
                                spellCheck={false}
                                required
                                autoFocus
                                className={inputClass + " mb-4 min-h-[44px]"}
                            />
                            <label htmlFor="password" className="mb-1 font-semibold">Password</label>
                            <input
                                id="password"
                                type="password"
                                name="password"
                                autoComplete="current-password"
                                required
                                className={inputClass + " mb-4 min-h-[44px]"}
                            />
                            {error === "credentials" && <p role="alert" className={alertClass + " mb-2"}>The username or password was incorrect. Try again.</p>}
                            <button type="submit" className={primaryButtonClass + " mt-2"}>Sign in</button>
                        </form>
                    </>
                ) : (
                    <>
                        <p role="status" className="text-text-400">
                            {error ? "This sign-in request has expired. Start again from the app you were opening." : "Opening your workspace…"}
                        </p>
                        <a className={"mt-4 inline-block " + linkClass} href={home}>Open Excelsior</a>
                    </>
                )}
            </section>
        </main>
    );
};
