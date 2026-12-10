import { CodingAgentAuthorizationHelper } from "../../../../coding_agent/authorization_helper.js";
import { CodingAgentDb } from "../../../../coding_agent/db.coding_agent.js";
import { isUuid } from "../../../../util/util.js";
import { TaskExecutionUserDb } from "../../../task/db.task_execution_users.js";
import { WorkerConfig } from "../../model.js";

export class MachineHelper {
    /**
     * The worker's machine, as long as its owner still may use it and the
     * task is the owner's alone: a subscription login belongs to one person.
     */
    static async forTask(config: WorkerConfig, taskExecutionId: string): Promise<CodingAgentDb> {
        const machineId = config.variables?.machine;
        const machine = isUuid(machineId) ? await CodingAgentDb.findOne({
            where: {
                id: machineId,
                orgId: config.orgId,
                pairingExpiresAt: null,
            },
        }) : null;
        if (!machine || !(await CodingAgentAuthorizationHelper.ownerMayUse(machine))) {
            throw new Error("Choose a registered machine to run this subscription worker.");
        }
        const participants = await TaskExecutionUserDb.findAll({
            where: {
                taskExecutionId,
            },
            attributes: ["userId"],
        });
        if (participants.length !== 1 || participants[0].userId !== machine.userId) {
            throw new Error("A subscription worker only works on tasks for the owner of its machine.");
        }
        return machine;
    }
}
