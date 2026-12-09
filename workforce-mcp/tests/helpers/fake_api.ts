import { createServer, IncomingMessage, Server } from "http";
import { AddressInfo } from "net";

export interface RecordedRequest {
    method: string;
    path: string;
    query: URLSearchParams;
    authorization?: string;
    body?: unknown;
}

export type FakeRoute = (request: RecordedRequest) => unknown;

async function readBody(req: IncomingMessage): Promise<unknown> {
    let body = "";
    for await (const chunk of req) {
        body += String(chunk);
    }
    return body ? JSON.parse(body) : undefined;
}

/**
 * A stand-in for the Workforce API. Routes are keyed by "METHOD /path" below the base path.
 */
export class FakeApi {
    requests: RecordedRequest[] = [];
    private server: Server;

    constructor(private basePath: string, private routes: Record<string, FakeRoute>) {
        this.server = createServer((req, res) => {
            const url = new URL(req.url ?? "/", "http://127.0.0.1");
            readBody(req).then((body) => {
                const request: RecordedRequest = {
                    method: req.method ?? "GET",
                    path: url.pathname.slice(this.basePath.length),
                    query: url.searchParams,
                    authorization: req.headers.authorization,
                    body,
                };
                this.requests.push(request);
                const route = this.routes[`${request.method} ${request.path}`];
                res.setHeader("Content-Type", "application/json");
                if (!route) {
                    res.statusCode = 404;
                    res.end(JSON.stringify([{ message: "Not found" }]));
                    return;
                }
                res.statusCode = request.method === "POST" ? 201 : 200;
                res.end(JSON.stringify(route(request)));
            }).catch((err: Error) => {
                res.statusCode = 500;
                res.end(JSON.stringify([{ message: err.message }]));
            });
        });
    }

    async start(): Promise<string> {
        await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
        const { port } = this.server.address() as AddressInfo;
        return `http://127.0.0.1:${port}${this.basePath}`;
    }

    async stop(): Promise<void> {
        await new Promise<void>((resolve) => this.server.close(() => resolve()));
    }
}
