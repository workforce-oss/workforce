import type { InboxMessage } from "workforce-core/model";
import { CodingRunCardComponent } from "./CodingRunCard";
import { FormCardComponent } from "./FormCard";
import { WorkflowCardComponent } from "./WorkflowCard";

/**
 * Renders the card attached to an inbox message.
 */
export const CardComponent = (props: { orgId: string, flowId: string, message: InboxMessage }) => {
    const { orgId, flowId, message } = props;
    const card = message.card;
    if (!card) {
        return null;
    }
    switch (card.type) {
        case "form":
            return <FormCardComponent orgId={orgId} formId={card.formId} />;
        case "workflow":
            return <WorkflowCardComponent orgId={orgId} flowId={card.flowId} />;
        case "coding-run":
            return <CodingRunCardComponent orgId={orgId} flowId={flowId} runId={card.runId} />;
        default:
            return null;
    }
};
