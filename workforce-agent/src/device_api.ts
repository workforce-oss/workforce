import { CodingAgentDeviceAPI } from "workforce-api-client/dist/api/coding_agent_device_api.js";
import { CodingAgentRegistration, CodingRun, CodingRunClaim, CodingRunClaimRequest, CodingRunFinish, CodingRunProgress, CodingTurnClaim, CodingTurnClaimRequest, CodingTurnFinish } from "workforce-core/model";
import { TurnClient } from "./turn_runner.js";

const REQUEST_TIMEOUT_MS = 15_000;

/**
 * A failed device API call. The status tells the agent whether to retry.
 */
export class DeviceAPIError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
    }
}

/**
 * The calls a coding runner makes; tests substitute their own.
 */
export interface DeviceClient {
    claim(request: CodingRunClaimRequest): Promise<CodingRunClaim | undefined>;
    progress(runId: string, progress: CodingRunProgress): Promise<void>;
    finish(runId: string, finish: CodingRunFinish): Promise<CodingRun>;
}

/**
 * CodingAgentDeviceAPI for a registered server URL, with errors that carry
 * the response status and the server's [{ message }].
 */
export class DeviceAPI extends CodingAgentDeviceAPI implements DeviceClient, TurnClient {
    /**
     * @param server the API URL, for example https://workforce.example/workforce-api
     * @param accessToken the device token, or a pairing code to register
     */
    static forServer(server: string, accessToken: string): DeviceAPI {
        const url = new URL(server);
        return new DeviceAPI({
            basePath: url.pathname,
            resource: "coding-agent",
            objectType: "coding-agent-device",
            baseUrl: url.origin,
            accessToken,
            validate: () => [],
        });
    }

    async register(): Promise<CodingAgentRegistration> {
        return this.timed(super.register());
    }

    async claim(request: CodingRunClaimRequest): Promise<CodingRunClaim | undefined> {
        return this.timed(super.claim(request));
    }

    async progress(runId: string, progress: CodingRunProgress): Promise<void> {
        return this.timed(super.progress(runId, progress));
    }

    async finish(runId: string, finish: CodingRunFinish): Promise<CodingRun> {
        return this.timed(super.finish(runId, finish));
    }

    async claimTurn(request: CodingTurnClaimRequest): Promise<CodingTurnClaim | undefined> {
        return this.timed(super.claimTurn(request));
    }

    async finishTurn(turnId: string, finish: CodingTurnFinish): Promise<void> {
        return this.timed(super.finishTurn(turnId, finish));
    }

    async handleErrors(response: Response): Promise<void> {
        const body = await response.json().catch(() => undefined) as { message?: unknown }[] | undefined;
        const message = Array.isArray(body) && typeof body[0]?.message === "string"
            ? body[0].message
            : response.statusText;
        throw new DeviceAPIError(response.status, message);
    }

    // RestApi takes no abort signal. A late response is harmless: run claims are idempotent per attempt,
    // and a turn claimed by a lost response is queued again when the connection changes.
    private async timed<T>(request: Promise<T>): Promise<T> {
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
                reject(new DeviceAPIError(0, "Workforce did not respond in time."));
            }, REQUEST_TIMEOUT_MS);
        });
        try {
            return await Promise.race([request, timeout]);
        } finally {
            clearTimeout(timer);
        }
    }
}
