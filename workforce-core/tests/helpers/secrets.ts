import express from "express";
import { auth } from "express-oauth2-jwt-bearer";
import { http, HttpResponse } from "msw";
import request from "supertest";
import { EncryptionService } from "../../src/crypto/encryption_service.js";
import { SecretRoutes } from "../../src/secrets/api.js";

const secretServiceUri = "https://localhost:3100";

/**
 * Points the engine's SecretServiceClient at an in-process secrets service
 * and initializes encryption with the test keys. Use with issuerHandlers,
 * which issue the client's tokens.
 */
export async function configureSecretService(): Promise<void> {
    process.env.OAUTH2_ISSUER_URI = secretServiceUri;
    process.env.OAUTH2_CLIENT_ID = "workforce-api";
    process.env.OAUTH2_CLIENT_SECRET = "test-secret";
    process.env.OAUTH2_AUDIENCE = "https://api/";
    process.env.SECRET_SERVICE_URI = secretServiceUri;
    const publicKeys = new Map();
    publicKeys.set("workforce-api", "test-pub.pem");
    publicKeys.set("secret-service", "test-pub.pem");
    await EncryptionService.init("test-priv.pem", "test-pub.pem", "test-password", publicKeys);
}

/**
 * msw handlers that serve the secrets service's routes from SecretRoutes.
 */
export function secretServiceHandlers() {
    const app = express();
    app.use(
        auth({
            issuerBaseURL: `${secretServiceUri}/`,
            audience: "https://api/",
        })
    );
    app.use("/secrets", SecretRoutes);

    const forward = async (method: "get" | "post" | "put", path: string, incoming: Request) => {
        const body = method === "get" ? undefined : await incoming.text();
        let call = request(app)[method](path).set("Authorization", incoming.headers.get("Authorization") ?? "");
        if (body) {
            call = call.set("Content-Type", "application/json").send(body);
        }
        const response = await call;
        return HttpResponse.json(response.body, { status: response.status });
    };

    return [
        http.get(`${secretServiceUri}/secrets/:id`, ({ request: incoming, params }) => forward("get", `/secrets/${params.id as string}`, incoming)),
        http.post(`${secretServiceUri}/secrets`, ({ request: incoming }) => forward("post", "/secrets", incoming)),
        http.put(`${secretServiceUri}/secrets/:id`, ({ request: incoming, params }) => forward("put", `/secrets/${params.id as string}`, incoming)),
    ];
}
