// The API location is configurable at build time; the default is the local
// proxy in development and the same origin in production.
const defaultApiUrl = process.env.NODE_ENV === "development"
    ? "http://localhost:8084/workforce-api"
    : "/workforce-api";

const apiUrl = new URL(process.env.REACT_APP_WORKFORCE_API_URL ?? defaultApiUrl, window.location.origin);

export const workforceUrl = apiUrl.origin;
export const workforceBasePath = apiUrl.pathname.replace(/\/$/, "");
export const workforceApiUrl = workforceUrl + workforceBasePath;
export const workforceSocketUrl = workforceUrl.replace(/^http/, "ws");
export const workforceAuthUrl = process.env.REACT_APP_WORKFORCE_AUTH_URL ?? workforceUrl + "/insecure";
