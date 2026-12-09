import { alertClass } from "../../_layout/classes";
import { FormCardComponent } from "../../inbox/FormCard";
import type { ToolProps } from "../ToolProps";
import { workforceLink } from "./workforceLink";

export const FormToolComponent = (props: ToolProps) => {
    const link = workforceLink(props.output.directUrl);
    const orgId = link?.searchParams.get("orgId");
    const formId = link?.searchParams.get("formId");
    if (!orgId || !formId || orgId !== props.orgId) {
        return <p role="alert" className={"p-4 " + alertClass}>This form is unavailable in this workspace.</p>;
    }
    return (
        <div className="h-full overflow-auto p-4 text-text-100">
            <FormCardComponent key={formId} orgId={orgId} formId={formId} />
        </div>
    );
};
