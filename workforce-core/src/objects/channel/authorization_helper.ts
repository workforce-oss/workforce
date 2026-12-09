import { RequestHandler } from "express";
import { JWTPayload } from "express-oauth2-jwt-bearer";
import { Logger } from "../../logging/logger.js";
import { WebhookAuthClaimsValidation, WebhookRouteManager } from "../../manager/webhook_route_manager.js";
import { jsonParse } from "../../util/json.js";
import { ChannelDb } from "./db.js";
import { ChannelConfig } from "./model.js";

export class ChannelAuthorizationHelper {
    /**
     * Loads :channelId, scoped to :orgId (and :flowId when present), into
     * res.locals.channel. Responds 404 when the channel does not exist or the
     * caller does not satisfy the channel's own access rules.
     */
    static withChannelAccess(): RequestHandler {
        return (req, res, next) => {
            const { orgId, flowId, channelId } = req.params;
            ChannelDb.findOne({
                where: {
                    id: channelId,
                    orgId,
                    ...(flowId ? { flowId } : {}),
                },
            }).then((channel) => {
                if (!channel || !req.auth?.payload || !this.canAccess(channel.toModel(), req.auth.payload)) {
                    res.status(404).send([{ message: "Not Found" }]);
                    return;
                }
                res.locals.channel = channel;
                next();
            }).catch((err: Error) => {
                Logger.getInstance("ChannelAuthorizationHelper").error(`withChannelAccess() channelId=${channelId} error=${err.message}`);
                res.status(404).send([{ message: "Not Found" }]);
            });
        };
    }

    /**
     * Native and custom channels can restrict who may use them with the
     * oauth2_issuer_uri, oauth2_audience and oauth2_claims variables. The
     * same rules apply to reading and writing the channel's inbox.
     */
    static canAccess(channel: ChannelConfig, payload: JWTPayload): boolean {
        if (channel.type !== "native-channel" && channel.type !== "custom-channel") {
            return true;
        }
        const variables = channel.variables ?? {};
        if (variables.oauth2_issuer_uri && variables.oauth2_issuer_uri !== payload.iss) {
            return false;
        }
        if (variables.oauth2_audience) {
            const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
            if (!audiences.includes(variables.oauth2_audience as string)) {
                return false;
            }
        }
        if (!variables.oauth2_claims) {
            return true;
        }
        const claims = typeof variables.oauth2_claims === "string"
            ? jsonParse<Record<string, WebhookAuthClaimsValidation>>(variables.oauth2_claims)
            : variables.oauth2_claims as Record<string, WebhookAuthClaimsValidation>;
        if (!claims) {
            return false;
        }
        return WebhookRouteManager.claimsMatch(payload, claims);
    }
}
