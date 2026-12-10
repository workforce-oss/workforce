import { GitActor } from "../../../../git/model.js";
import { WorkRequestDb } from "../../../worker/db.work_request.js";

/**
 * Who a resource's write acts as in a Workforce repository: the worker of
 * the task that wrote it, through the resource.
 */
export async function gitActorFor(resourceId: string, taskExecutionId?: string): Promise<GitActor> {
    const workRequest = taskExecutionId ? await WorkRequestDb.findOne({
        where: {
            taskExecutionId,
        },
    }) : null;
    return {
        resourceId,
        ...(workRequest?.workerId ? { workerId: workRequest.workerId } : {}),
    };
}
