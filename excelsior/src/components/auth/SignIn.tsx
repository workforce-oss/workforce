import { useEffect } from "react";
import { authUrl } from "../inbox/api";
import "./sign-in.css";

// A personal server has one browser session even if the user bookmarks another
// spelling of its loopback address. Start a new PKCE exchange on the login origin
// so the callback and its verifier stay in the same browser storage.
function localExcelsiorHome(redirect: string | null, home: string) {
    if (!redirect) return;
    let callback: URL;
    try { callback = new URL(redirect); } catch { return; }
    const here = window.location;
    const loopback = ["localhost", "127.0.0.1", "[::1]"];
    if (callback.origin === here.origin || callback.protocol !== here.protocol || callback.port !== here.port ||
        !loopback.includes(callback.hostname) || !loopback.includes(here.hostname) ||
        callback.pathname.replace(/\/$/, "") !== home.replace(/\/$/, "")) return;
    const url = new URL(home, here.origin);
    url.search = callback.search;
    url.hash = callback.hash;
    return url.href;
}

export default function SignIn() {
    const params = new URLSearchParams(window.location.search);
    const state = params.get("state");
    const error = params.get("error");
    // A bookmark needs a fresh authorization request with a verifier and a return URL.
    const home = window.location.pathname.replace(/\/login\/?$/, "/");
    const canonicalHome = localExcelsiorHome(params.get("redirect_uri"), home);
    useEffect(() => {
        document.title = "Sign in · Excelsior";
        if (canonicalHome) window.location.replace(canonicalHome);
        else if (!state && !error) window.location.replace(home);
    }, [state, error, home, canonicalHome]);

    return <main className="excelsior-sign-in">
        <section className="sign-in-panel" aria-labelledby="sign-in-title">
            <div className="sign-in-wordmark">Excelsior</div>
            <h1 id="sign-in-title">Sign in</h1>
            {canonicalHome || error === "expired" || !state ? <>
                <p role="status">{error ? "This sign-in request has expired. Start again from the app you were opening." : "Opening your workspace…"}</p>
                <a href={home}>Open Excelsior</a>
            </> : <>
                <p>Use your Workforce account to continue.</p>
                <form action={authUrl.replace(/\/$/, "") + "/login"} method="post">
                    <input type="hidden" name="state" value={state} />
                    <input type="hidden" name="login_view" value="excelsior" />
                    <label htmlFor="username">Username</label>
                    <input id="username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus />
                    <label htmlFor="password">Password</label>
                    <input id="password" type="password" name="password" autoComplete="current-password" required />
                    {error === "credentials" && <p role="alert">The username or password was incorrect. Try again.</p>}
                    <button type="submit">Sign in</button>
                </form>
            </>}
        </section>
    </main>;
}
