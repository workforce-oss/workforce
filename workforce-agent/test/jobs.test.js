import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { activityBuffer, formatActivity } from "../src/activity.js";
import { runCodingJob } from "../src/jobs.js";

test("unattended providers use stdin in the registered checkout and report failures", { skip: process.platform === "win32" }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "coding-job-test-"));
    const path = process.env.PATH;
    process.env.PATH = dir + delimiter + path;
    try {
        for (const provider of ["codex","claude"]) {
            await writeFile(join(dir,provider), `#!/usr/bin/env node
const fs=require("fs"), input=fs.readFileSync(0,"utf8").split("\\n")[0];
const report={outcome:input==="blocked"?"blocked":"completed", summary:input};
const modelArg=process.argv.indexOf("--model");
if(input==="select" ? modelArg<0 || process.argv[modelArg+1]!=="test-model" : modelArg>=0)process.exit(7);
if(input.startsWith("fail")) process.exit(1);
if(process.cwd()!==fs.realpathSync(${JSON.stringify(dir)})) process.exit(3);
if(process.argv.includes("exec")) {
 if(!process.argv.includes("--json"))process.exit(4);
 console.log(JSON.stringify({type:"item.started",item:{type:"command_execution",command:"pwd"}}));
 fs.writeFileSync(process.argv[process.argv.indexOf("--output-last-message")+1],JSON.stringify(report));
} else {
 if(!process.argv.includes("stream-json"))process.exit(4);
 console.log(JSON.stringify({type:"assistant",message:{content:[{type:"tool_use",name:"Bash",input:{command:"pwd"}}]}}));
 console.log(JSON.stringify({type:"result",subtype:"success",structured_output:report,permission_denials:input==="denied"?[{}]:[]}));
}
`, { mode: 0o700 });
            const output = [];
            assert.equal(await runCodingJob(provider,dir,"--a prompt with spaces", undefined, line => {if (line) output.push(line);}),"--a prompt with spaces");
            assert.deepEqual(output, ["$ pwd"]);
            assert.equal(await runCodingJob(provider,dir,"select",undefined,undefined,"test-model"),"select");
            await assert.rejects(runCodingJob(provider,dir,"bad",undefined,undefined,"--another-flag"), /valid model/);
            await assert.rejects(runCodingJob(provider,dir,"fail"),/exited/);
            await assert.rejects(runCodingJob(provider,dir,"blocked"),/blocked/);
        }
        await assert.rejects(runCodingJob("claude",dir,"denied"),/permission/);
    } finally {
        process.env.PATH = path;
        await rm(dir,{recursive:true,force:true});
    }
});

test("renders provider tool activity and retains a bounded terminal tail", () => {
    const buffer = activityBuffer();
    assert.equal(formatActivity("codex", {type:"item.completed", item:{type:"reasoning",text:"hidden"}}), undefined);
    assert.equal(formatActivity("claude", {type:"assistant", message:{content:[{type:"thinking",thinking:"hidden"}]}}), "");
    buffer.append(formatActivity("codex", {type:"item.started", item:{type:"command_execution",command:"pwd"}}));
    buffer.append(formatActivity("claude", {type:"user", message:{content:[{type:"tool_result",content:"/checkout"}]}}));
    assert.match(buffer.snapshot().output, /\$ pwd/);
    assert.match(buffer.snapshot().output, /checkout/);
    buffer.append("x".repeat(15000));
    assert.equal(buffer.snapshot().output.length, 12000);
    assert.equal(buffer.snapshot().sequence, 3);
});
