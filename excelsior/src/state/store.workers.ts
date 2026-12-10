import { WorkforceAPIClient } from "workforce-api-client";
import type { CodingAgent, CredentialConfig, Skill, VariableSchemaValidationError, WorkerConfig } from "workforce-core/model";
import { create } from "zustand";

export type WorkersState = {
    workers: WorkerConfig[];
    // Saved provider keys that AI workers can use.
    credentials: CredentialConfig[];
    skills: Skill[];
    // The signed-in user's registered machines, which run subscription models.
    machines: CodingAgent[];
    loaded: boolean;
    loadWorkers: (orgId: string) => Promise<WorkerConfig[]>;
    saveWorker: (worker: WorkerConfig) => Promise<WorkerConfig>;
    deleteWorker: (orgId: string, workerId: string) => Promise<void>;
    createCredential: (credential: CredentialConfig) => Promise<CredentialConfig>;
};

/**
 * The API reports validation problems as a list whose messages carry terminal colors.
 */
const resultOrThrow = <T>(result: T | VariableSchemaValidationError[]): T => {
    if (Array.isArray(result)) {
        const messages = result.map((error) => error.message.replace(/\u001b\[[0-9;]*m/g, "").replace(/\s+/g, " ").trim());
        throw new Error(messages.join("\n"));
    }
    return result;
};

export const workersStore = create<WorkersState>()((set, get) => ({
    workers: [],
    credentials: [],
    skills: [],
    machines: [],
    loaded: false,
    loadWorkers: async (orgId: string) => {
        const [workers, credentials, skills, machines] = await Promise.all([
            WorkforceAPIClient.WorkerAPI.list({ orgId }),
            WorkforceAPIClient.CredentialAPI.list({ orgId }),
            WorkforceAPIClient.SkillAPI.list({ orgId }),
            WorkforceAPIClient.CodingAgentAPI.list({ orgId }),
        ]);
        set({
            workers,
            credentials: credentials.filter((credential) => credential.type === "ai-worker"),
            skills,
            // A machine still pairing can't run anything yet.
            machines: machines.filter((machine) => machine.status === "online" || machine.status === "offline"),
            loaded: true,
        });
        return workers;
    },
    saveWorker: async (worker: WorkerConfig) => {
        const options = { orgId: worker.orgId };
        const saved = resultOrThrow(worker.id
            ? await WorkforceAPIClient.WorkerAPI.update(worker, worker.id, options)
            : await WorkforceAPIClient.WorkerAPI.create(worker, options));
        await get().loadWorkers(worker.orgId);
        return saved;
    },
    deleteWorker: async (orgId: string, workerId: string) => {
        await WorkforceAPIClient.WorkerAPI.delete(workerId, { orgId });
        await get().loadWorkers(orgId);
    },
    createCredential: async (credential: CredentialConfig) => {
        const saved = resultOrThrow(await WorkforceAPIClient.CredentialAPI.create(credential, { orgId: credential.orgId }));
        set({ credentials: [...get().credentials, saved] });
        return saved;
    },
}));
