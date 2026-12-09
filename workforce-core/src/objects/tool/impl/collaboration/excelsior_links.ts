import { Configuration } from "../../../../config/configuration.js";
import { HumanState } from "../../../base/model.js";
import { Form } from "../../model.js";

// What a chat client needs to render and submit a form.
export type InlineForm = Pick<Form, "id" | "title" | "fields" | "status" | "answers" | "secretFields">;

/**
 * Human state for tool output that Excelsior renders. The type tells
 * Excelsior which view to open; the link opens it directly.
 */
export class ExcelsiorLinks {
    /**
     * Chat clients render the form inline from data.form and submit it over
     * the chat connection. The link opens it in Excelsior.
     */
    static form(args: { orgId: string; flowId: string; channelId: string; form: InlineForm }): HumanState {
        const { form, ...params } = args;
        return {
            name: form.title,
            type: "workforce-form",
            directUrl: this.url({ ...params, formId: form.id }),
            data: {
                form,
            },
        };
    }

    static workflow(args: { orgId: string; flowId: string; channelId: string; workflowId: string; threadId?: string }): HumanState {
        return {
            name: "Workflow",
            type: "workforce-workflow",
            directUrl: this.url({ ...args }),
        };
    }

    static codingRun(args: { orgId: string; flowId: string; channelId: string; runId: string }): HumanState {
        return {
            name: "Coding task",
            type: "workforce-coding-run",
            directUrl: this.url({ ...args }),
        };
    }

    private static url(params: Record<string, string | undefined>): string {
        const query = new URLSearchParams();
        for (const [key, value] of Object.entries(params)) {
            if (value) {
                query.set(key, value);
            }
        }
        return `${Configuration.ExcelsiorBasePath}?${query.toString()}`;
    }
}
