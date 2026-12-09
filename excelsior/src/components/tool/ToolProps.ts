import type { NativeChatSocketAPI } from "workforce-api-client";
import type { ToolCall } from "workforce-core/model";

export interface ToolProps {
    output: NonNullable<ToolCall["humanState"]>;
    orgId: string;
    outputEvent?: string;
    chatSocketApi?: NativeChatSocketAPI;
}
