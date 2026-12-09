import { BaseConfig } from "../base/model.js";

export interface CredentialConfig extends BaseConfig {
    secretId?: string;
}
/*
 * A value kept in the secret manager that workers refer to as
 * {{secret:<id>}} instead of seeing it. It can be resolved only by objects
 * in the flow where it was collected.
 */
export interface SecretReference {
    id: string;
    orgId: string;
    flowId: string;
    label: string;
    formId?: string;
}
