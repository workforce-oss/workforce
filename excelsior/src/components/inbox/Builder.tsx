import { useEffect } from "react";
import { WorkforceAPIClient } from "workforce-api-client";
import type { FlowConfig } from "workforce-core/model";
import { WorkflowBuilderComponent } from "workforce-ui-core";
import { sessionStore } from "../../state/store.session";
import { TopBarComponent } from "../_layout/TopBar";

const saveDraft = async (orgId: string, flow: FlowConfig): Promise<void> => {
    const result = await WorkforceAPIClient.FlowAPI.create(flow, {
        orgId,
        queryParams: { createOnly: "true" },
    });
    if (Array.isArray(result)) {
        throw new Error(result.map((error) => error.message).join("\n"));
    }
};

export const BuilderComponent = () => {
    const signIn = sessionStore((state) => state.signIn);
    const orgId = new URLSearchParams(window.location.search).get("orgId");
    const home = orgId ? "?orgId=" + encodeURIComponent(orgId) : "?";

    useEffect(() => {
        signIn().catch((e: Error) => console.error(e));
    }, [signIn]);

    return (
        <div className="min-h-[100dvh] w-full bg-bg-100 text-text-100">
            <TopBarComponent home={home} title={<h1 className="inline">Workflow builder</h1>} />
            <main className="mx-auto w-full max-w-4xl p-6">
                <WorkflowBuilderComponent onSaveDraft={orgId ? (flow: FlowConfig) => saveDraft(orgId, flow) : undefined} />
            </main>
        </div>
    );
};
