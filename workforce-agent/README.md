# workforce-agent

Run Claude Code or Codex on this computer and interact with its native terminal from Excelsior. Sessions use the provider CLI, login, tools, files, and permissions of the operating system account running the agent.

1. Install Node.js 20.17 or later and sign in to the provider CLI you want to use. The agent looks for `claude` and `codex` on PATH.
2. Open **Coding sessions → Register machine** in Excelsior. Enter a machine name and create a pairing code.
3. Run the install command displayed in Excelsior. The Workforce server supplies the package. From the directory where coding tasks should run, register and paste the code at the prompt.

   ```sh
   workforce-agent register --server https://workforce.example/workforce-api --workspace .
   workforce-agent start
   ```

4. Keep the agent running. Select the machine in Excelsior, choose Claude Code or Codex, and start a session. You can close the tab and reattach to a running session. **End session** terminates the selected provider process. Stopping the agent ends its live terminals. Each provider manages its own saved conversations.

Each registration belongs to one Workforce user in one organization and selects one starting directory. The provider's sandbox and approval settings govern its access. The agent opens an outbound WebSocket and reconnects after a connection loss. Terminal input and output travel through the Workforce server and Redis relay. The agent keeps the terminal screen in memory for reattachment.

Registration credentials are stored in `~/.workforce-agent/config.json` (mode 0600). To register another directory or replace a revoked registration, choose a different file with `--config <file>` on both commands. To disconnect a machine, use **Revoke registration** in Excelsior. Connected agents check their registration every ten seconds; a revoked agent exits with status 1.

For a local server, use `http://localhost:8084/workforce-api`. Remote connections use HTTPS. No inbound port on the coding machine is required.

### Automatic coding tasks

An agent can also accept work without an open browser. Choose the workflow and provider when starting the paired machine:

```sh
workforce-agent start --auto-flow <workflow-UUID> --provider codex
```

Use `--provider claude` for Claude Code. In the personal installation, the workflow UUID is in `~/.workforce/personal/development-flow-id`. Add `--config ~/.workforce/personal/agent.json` to use that installation's registration. The workflow coordinator calls `run_coding_task` through its Workforce Agent tool. The registered machine claims one task at a time for that workflow and owner, runs it in the paired checkout, and submits the provider's final message or failure. The originating tool waits for this result. Excelsior shows the status and result under **Tasks**.

The agent does not poll. It claims a task when it connects, when the server announces a new one, and after finishing each task. Keep the agent running while work is in progress. A network disconnect can delay result delivery. An interrupted run is reported as failed when the agent restarts. Review any partial edits before retrying. Interactive terminal sessions are still available under **Coding sessions**.

Open **Agent settings** in Excelsior to save a default machine and provider for your account in the selected organization. Automatic tasks wait for that machine to run with the matching `--auto-flow`. An explicit provider preference takes effect on the next claim with an updated agent. The arrow on the workspace’s right edge reopens the selected task. Its read-only run console shows recent command activity, output and file changes from the provider; the owning user can reopen it after completion. Use **Coding sessions** for an interactive terminal.

### Model selection

In Excelsior **Agent settings**, save a model ID or alias for Codex and Claude Code independently. A blank field uses the runner's preference. The machine can supply an automatic default with `workforce-agent start --auto-flow <workflow-UUID> --provider codex --model <model-id>`. If neither specifies a model, the provider CLI chooses its own default.

For a single development task, name the provider and model in chat (for example, “Use Claude Code with sonnet for this task”). The coordinator can pass optional `provider` and `model` arguments to `run_coding_task`. The claimed model appears on the task card. Interactive sessions also accept a model before launch. Model availability depends on the provider login on the selected machine.

### Verified local builds

Set `variables.build_profile` on a Workforce Agent tool to select a named profile in the machine's registration file. Only agents advertising the requested profile can claim that job. For the built-in Workforce Development workflow, start the registered agent with `--auto-flow <workflow-UUID> --build-profile workforce-development`. This preset targets the registered checkout's `v2` branch, runs the root npm build and publishes the personal Excelsior UI. Keep the shared checkout clean before submitting a task.

For another repository, a local profile can be configured alongside the existing registration fields:

```json
{"buildProfiles":{"project":{"branch":"main","command":["npm","run","build"]}}}
```

The runner records the base commit and gives the provider a temporary linked worktree in the same repository. It applies the candidate to the registered checkout only if the checkout is still clean and on the recorded revision. Build output is streamed to the task console. Failed builds leave the candidate staged for repair. If IDE changes prevent applying it, the failure includes the worktree path. Successful builds record a local commit with a `Workforce-Task` trailer. A pending receipt next to the registration file lets the same machine report that SHA after reconnecting.

## Protocol

The agent talks to the server through `CodingAgentDeviceAPI` (`workforce-api-client`) and one WebSocket:

- `POST /coding-agent/register` with the pairing code as the bearer token returns `{ id, token }`. The other calls use the device token.
- `WS /coding-agent/connect`: the agent sends `{ token }`; the server answers `{ success: true, message, connectionId }`. Close code 1008 means the registration was revoked or is invalid (the agent exits); 1013 means the server still sees a previous connection (the agent reconnects with backoff). Afterwards the server sends `{ peerId, payload }` (terminal traffic from a browser; `{ type: "detach" }` when that browser leaves) or `{ type: "run-available" }`, and the agent sends `{ peerId, payload }` (`"*"` addresses every browser).
- `POST /coding-agent/runs/claim` with `{ connectionId, attemptId, provider, workspace, flowId, defaultModel?, buildProfiles }` returns a run or 204. The agent generates `attemptId` per attempt and repeats it until a claim returns a run, so a claim whose response was lost resumes the same run.
- `POST /coding-agent/runs/:id/progress` with `{ attemptId, sequence, output, stage? }` while a run is active, and `POST /coding-agent/runs/:id/finish` with `{ attemptId, failed, result, receipt?, output? }`. A 404 or 409 on finish means the run is no longer assigned to the attempt.

## Development

```sh
yarn workspace workforce-agent build   # type-check, then bundle src/index.ts to dist/index.js
yarn workspace workforce-agent test    # mocha specs in tests/
node workforce-agent/dist/index.js --help
```

The build bundles the device API client into `dist/index.js`, so the package installed from the server's tarball needs only its runtime dependencies. Build before packing.
