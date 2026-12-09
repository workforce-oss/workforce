import { WorkflowBuilder } from "workforce-ui-core/dist/workflow/WorkflowBuilder.js";
import "workforce-ui-core/workflow-builder.css";

import { call } from "./api";

export default function Builder() {
    const org = new URLSearchParams(window.location.search).get("orgId");
    const query = org ? "?orgId=" + encodeURIComponent(org) : "?";
    return <main className="workflow-page w-full"><a className="block mb-4 underline" href={query}>Excelsior workspace</a><WorkflowBuilder
        onSaveDraft={org ? async flow => { await call("/orgs/" + encodeURIComponent(org) + "/flows?createOnly=true", { body: flow }); } : undefined} /></main>;
}
