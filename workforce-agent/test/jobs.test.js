import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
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
if(input.startsWith("fail")) process.exit(1);
if(process.cwd()!==fs.realpathSync(${JSON.stringify(dir)})) process.exit(3);
if(process.argv.includes("exec")) fs.writeFileSync(process.argv[process.argv.indexOf("--output-last-message")+1],JSON.stringify(report));
else console.log(JSON.stringify({subtype:"success",structured_output:report,permission_denials:input==="denied"?[{}]:[]}));
`, { mode: 0o700 });
            assert.equal(await runCodingJob(provider,dir,"--a prompt with spaces"),"--a prompt with spaces");
            await assert.rejects(runCodingJob(provider,dir,"fail"),/exited/);
            await assert.rejects(runCodingJob(provider,dir,"blocked"),/blocked/);
        }
        await assert.rejects(runCodingJob("claude",dir,"denied"),/permission/);
    } finally {
        process.env.PATH = path;
        await rm(dir,{recursive:true,force:true});
    }
});
