import { Op, fn, col } from "sequelize";
import { InboxEntryDb } from "./db.js";
import { ChannelDb } from "../objects/channel/db.js";
import { ChannelSessionDb } from "../objects/channel/db.session.js";
import { TaskExecutionDb } from "../objects/task/db.task_execution.js";
import { TaskExecutionUserDb } from "../objects/task/db.task_execution_users.js";
import { TaskDb } from "../objects/task/db.js";

interface Thread { id: string; title: string; updated: number; executionIds: string[] }

function threadFrom(inputs?: Record<string, string>) {
    try {
        const raw = inputs?.channelMessageData;
        const d = typeof raw === "string" ? JSON.parse(raw) : raw;
        return String(d?.threadId || d?.thread_ts || d?.thread_id || d?.ts || "");
    } catch { return ""; }
}

export async function channelThreads(channel: ChannelDb, userId: string): Promise<Thread[]> {
    const [groups, executions, sessions] = await Promise.all([
        InboxEntryDb.findAll({ where: {channelId: channel.id, threadId: {[Op.ne]: ""}}, group: ["threadId"],
            attributes: ["threadId", [fn("MIN", col("createdAt")), "first"], [fn("MAX", col("createdAt")), "last"]] }),
        TaskExecutionDb.findAll({ where: {orgId: channel.orgId}, include: [
            {model: TaskDb, where: {flowId: channel.flowId}}, {model: TaskExecutionUserDb, where: {userId}, attributes: []} ] }),
        ChannelSessionDb.findAll({ where: {channelId: channel.id}, attributes: ["taskExecutionId"] }),
    ]);
    const threads = new Map<string, Thread>();
    const ensure = (id: string, date: number) => {
        const thread = threads.get(id) ?? {id, title: "", updated: date, executionIds: []};
        thread.updated = Math.max(thread.updated, date);
        threads.set(id, thread);
        return thread;
    };
    if (groups.length) {
        const firstDates = groups.map(group => new Date(group.get("first") as string | Date));
        const first = await InboxEntryDb.findAll({where: {channelId: channel.id, createdAt: {[Op.in]: firstDates}}, attributes: ["threadId","text","createdAt"], order: [["createdAt","ASC"],["id","ASC"]] });
        const titles = new Map<string,string>();
        for (const entry of first) if (!titles.has(entry.threadId) && entry.text) titles.set(entry.threadId, entry.text);
        for (const group of groups) ensure(group.threadId, new Date(group.get("last") as string | Date).getTime()).title = titles.get(group.threadId)?.slice(0,100) ?? "";
    }
    const attached = new Set(sessions.map(s => s.taskExecutionId));
    for (const execution of executions) {
        const inputs = execution.toModel().inputs;
        const id = threadFrom(inputs);
        const triggers = execution.task.toModel().triggers ?? [];
        if (!id || !(attached.has(execution.id) || triggers.includes(channel.id) && (threads.has(id) || triggers.length === 1))) continue;
        const thread = ensure(id, Number(execution.timestamp));
        if (!thread.title && typeof inputs?.message === "string") thread.title = inputs.message.slice(0,100);
        thread.executionIds.push(execution.id);
    }
    return [...threads.values()].sort((a,b) => b.updated - a.updated || a.id.localeCompare(b.id));
}
