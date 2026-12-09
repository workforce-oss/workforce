import bodyParser from "body-parser";
import { Request, RequestHandler, Response, Router } from "express";
import { AuthorizationHelper } from "../../identity/authorization_helper.js";
import { Logger } from "../../logging/logger.js";
import { reviver } from "../../util/json.js";
import { isUuid } from "../../util/util.js";
import { ChannelAuthorizationHelper } from "../channel/authorization_helper.js";
import { ChannelDb } from "../channel/db.js";
import { FormDb } from "./db.form.js";
import { CollaborationForms } from "./impl/collaboration/collaboration_forms.js";

const roles = ["admin", "maintainer"];

/**
 * Forms requested by workers through the collaboration tool, for Excelsior's
 * form page. Chat clients submit over the chat connection instead.
 * Mounted at /orgs/:orgId/forms
 */
export const FormRouter: Router = (() => {
    const router = Router({ mergeParams: true });

    router.get("/:id", [
        AuthorizationHelper.withOrgRole(roles),
        withFormAccess(),
        (req: Request, res: Response) => {
            res.send((res.locals.form as FormDb).toModel());
        },
    ]);

    router.post("/:id/submit", [
        bodyParser.json({
            reviver: reviver,
            limit: "128kb",
        }),
        AuthorizationHelper.withOrgRole(roles),
        withFormAccess(),
        async (req: Request, res: Response) => {
            try {
                const body = (req.body ?? {}) as { values?: unknown; privateFields?: unknown };
                const result = await CollaborationForms.submit({
                    orgId: req.params.orgId,
                    formId: req.params.id,
                    values: body.values,
                    privateFields: body.privateFields ?? [],
                    userId: req.auth!.payload.sub!,
                });
                if ("status" in result) {
                    res.status(result.status).send([{ message: result.message }]);
                    return;
                }
                const { form } = result;
                res.send(form);
            } catch (e) {
                Logger.getInstance("form-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error submitting form" }]);
            }
        },
    ]);

    return router;
})();

/**
 * Loads :id into res.locals.form. A form is visible to whoever may use the
 * channel it was requested in.
 */
function withFormAccess(): RequestHandler {
    return (req, res, next) => {
        const { orgId, id } = req.params;
        if (!isUuid(id)) {
            res.status(404).send([{ message: "Not Found" }]);
            return;
        }
        FormDb.findOne({
            where: {
                id,
                orgId,
            },
            include: [ChannelDb],
        }).then((form) => {
            const channel = form?.channel;
            if (!form || !channel || !ChannelAuthorizationHelper.canAccess(channel.toModel(), req.auth!.payload)) {
                res.status(404).send([{ message: "Not Found" }]);
                return;
            }
            res.locals.form = form;
            next();
        }).catch((err: Error) => {
            Logger.getInstance("form-api").error(`${req.originalUrl} ${err.message}`, err);
            res.status(500).send([{ message: "Unknown Error reading form" }]);
        });
    };
}
