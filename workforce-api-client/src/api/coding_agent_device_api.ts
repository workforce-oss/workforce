import { CodingAgentRegistration, CodingTurnClaim, CodingTurnClaimRequest, CodingTurnFinish } from "workforce-core/model";
import { RestApi, RestApiInstanceOptions } from "./base/rest_api.js";

/**
 * The API a registered machine uses: /coding-agent
 * The access token is the machine's device token (or, to register, its pairing code).
 */
export class CodingAgentDeviceAPI extends RestApi<CodingAgentRegistration, string> {
    static getInstance(options: RestApiInstanceOptions): CodingAgentDeviceAPI {
        return new CodingAgentDeviceAPI({
            basePath: options.basePath ?? "/workforce-api",
            resource: "coding-agent",
            objectType: "coding-agent-device",
            baseUrl: options.baseUrl,
            accessToken: options.accessToken,
            unAuthorizedCallBack: options.unAuthorizedCallBack,
            validate: () => []
        });
    }

    /**
     * Exchanges the pairing code this instance was created with for a device token.
     */
    public async register(): Promise<CodingAgentRegistration> {
        return await this.call<CodingAgentRegistration>({ method: "POST", subpath: "/register" });
    }

    /**
     * Returns the next turn a subscription worker sent this machine, or undefined when there is none.
     */
    public async claimTurn(request: CodingTurnClaimRequest): Promise<CodingTurnClaim | undefined> {
        return await this.call<CodingTurnClaim | undefined>({ method: "POST", subpath: "/turns/claim", body: request });
    }

    public async finishTurn(turnId: string, finish: CodingTurnFinish): Promise<void> {
        await this.call<void>({ method: "POST", subpath: `/turns/${turnId}/finish`, body: finish });
    }
}
