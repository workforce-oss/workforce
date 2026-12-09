export function workforceLink(directUrl?: string): URL | undefined {
    if (!directUrl) return undefined;
    try {
        const url = new URL(directUrl, window.location.href);
        if (url.origin === window.location.origin && url.pathname === "/excelsior/") return url;
    } catch {
        return undefined;
    }
}
