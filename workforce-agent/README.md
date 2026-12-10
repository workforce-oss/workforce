# workforce-agent

Run Claude Code or Codex on this computer and interact with its native terminal from Excelsior. Sessions use the provider CLI, login, tools, files, and permissions of the operating system account running the agent.

1. Install Node.js 20.17 or later and sign in to the provider CLI you want to use. The agent looks for `claude` and `codex` on PATH.
2. Open **Coding sessions → Register machine** in Excelsior. Enter a machine name and create a pairing code.
3. Run the install command displayed in Excelsior. The Workforce server supplies the package. From the directory where terminals should start, register and paste the code at the prompt. If that directory is a Git checkout, it is also the machine's first repository.

   ```sh
   workforce-agent register --server https://workforce.example/workforce-api --workspace .
   workforce-agent start
   ```

4. Keep the agent running. Select the machine in Excelsior, choose Claude Code or Codex, and start a session. You can close the tab and reattach to a running session. **End session** terminates the selected provider process. Stopping the agent ends its live terminals. Each provider manages its own saved conversations.

Each registration belongs to one Workforce user in one organization and selects one starting directory. The provider's sandbox and approval settings govern its access. The agent opens an outbound WebSocket and reconnects after a connection loss. Terminal input and output travel through the Workforce server and Redis relay. The agent keeps the terminal screen in memory for reattachment.

Registration credentials are stored in `~/.workforce-agent/config.json` (mode 0600). To register another directory or replace a revoked registration, choose a different file with `--config <file>` on both commands. To disconnect a machine, use **Revoke registration** in Excelsior. Connected agents check their registration every ten seconds; a revoked agent exits with status 1.

For a local server, use `http://localhost:8084/workforce-api`. Remote connections use HTTPS. No inbound port on the coding machine is required.

### Running in the background

Instead of keeping a terminal open, install the agent as a service of your user account: a launchd agent on macOS, a systemd user service on Linux. It starts at login and again if it stops.

```sh
workforce-agent service install     # starts it now
workforce-agent service status
workforce-agent service logs -n 100
workforce-agent service restart
workforce-agent service uninstall
```

The service runs `workforce-agent start` with the registration file (pass the same `--config`), the `PATH` of the shell that installed it, so it finds `claude`, `codex`, their ACP programs and `git`, and logs to `logs/agent.log` next to the registration file. Reinstall it after changing which Node.js or provider CLIs you use.

`workforce-agent update` installs the agent your Workforce server currently offers and restarts the service.

### Repositories

A machine works on any number of Git checkouts. Workforce knows each one by its `origin`, written as `host/owner/repo` (`git@github.com:acme/app.git` and `https://github.com/acme/app` are both `github.com/acme/app`), and matches it to a flow's coding tool that way.

```sh
workforce-agent repo add ~/git/app                       # an existing checkout
workforce-agent repo add git@github.com:acme/api.git     # clone into ~/.workforce-agent/repositories
workforce-agent repo list
workforce-agent repo remove github.com/acme/api          # the checkout stays on disk
```

A repository hosted by this Workforce server (its clone URL is on the Repositories page) is cloned and pushed with the machine's own registration: `repo add` makes `workforce-agent credential` that checkout's Git credential helper for the server, so the device token never appears in a remote URL or a Git config file.

Pass the same `--config` as `register` and `start`.

When a task uses a flow's coding tool, Workforce asks the machine for a worktree of that repository: a detached checkout of the base branch in `worktrees/<workspace id>` next to the registration file. The task's harness session works there, pushes go to a branch Workforce names, and the worktree is removed when the task ends. Work that never reached origin is kept on a local branch, `workforce/<workspace id>`, in the checkout. Commits use this machine's Git `user.name` and `user.email`. A running agent picks up changes without a restart and reports the list to Workforce, names and build profile names only, never paths; Excelsior shows it on the machine's page. Only one checkout of a repository can be registered. Checkouts can only be added on the machine itself.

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

Set `variables.build_profile` on a Workforce Agent tool to select a named profile of the checkout at the registered directory. Only agents advertising the requested profile can claim that job. For the built-in Workforce Development workflow, start the registered agent with `--auto-flow <workflow-UUID> --build-profile workforce-development`. This preset targets the registered checkout's `v2` branch, runs the root npm build and publishes the personal Excelsior UI. Keep the shared checkout clean before submitting a task.

Build profiles belong to a repository in the registration file:

```json
{"repositories":[{"path":"/Users/me/git/app","buildProfiles":{"project":{"branch":"main","command":["npm","run","build"]}}}]}
```

Automatic coding tasks use the profiles of the checkout at the registered directory. A registration written before repositories, with a top-level `buildProfiles`, is read as that checkout with those profiles.

The runner records the base commit and gives the provider a temporary linked worktree in the same repository. It applies the candidate to the registered checkout only if the checkout is still clean and on the recorded revision. Build output is streamed to the task console. Failed builds leave the candidate staged for repair. If IDE changes prevent applying it, the failure includes the worktree path. Successful builds record a local commit with a `Workforce-Task` trailer. A pending receipt next to the registration file lets the same machine report that SHA after reconnecting.

## Protocol

The agent talks to the server through `CodingAgentDeviceAPI` (`workforce-api-client`) and one WebSocket:

- `POST /coding-agent/register` with the pairing code as the bearer token returns `{ id, token }`. The other calls use the device token.
- `WS /coding-agent/connect`: the agent sends `{ token }`; the server answers `{ success: true, message, connectionId }`. Close code 1008 means the registration was revoked or is invalid (the agent exits); 1013 means the server still sees a previous connection (the agent reconnects with backoff). Afterwards the server sends `{ peerId, payload }` (terminal traffic from a browser; `{ type: "detach" }` when that browser leaves) or `{ type: "run-available" }`, and the agent sends `{ peerId, payload }` (`"*"` addresses every browser). On each connection, and when its list changes, the agent sends `{ type: "repositories", repositories: [{ repository, buildProfiles }] }`; each report replaces the last.
- `POST /coding-agent/runs/claim` with `{ connectionId, attemptId, provider, workspace, flowId, defaultModel?, buildProfiles }` returns a run or 204. The agent generates `attemptId` per attempt and repeats it until a claim returns a run, so a claim whose response was lost resumes the same run.
- `POST /coding-agent/runs/:id/progress` with `{ attemptId, sequence, output, stage? }` while a run is active, and `POST /coding-agent/runs/:id/finish` with `{ attemptId, failed, result, receipt?, output? }`. A 404 or 409 on finish means the run is no longer assigned to the attempt.

## Development

```sh
yarn workspace workforce-agent build   # type-check, then bundle src/index.ts to dist/index.js
yarn workspace workforce-agent test    # mocha specs in tests/
node workforce-agent/dist/index.js --help
```

The build bundles the device API client into `dist/index.js`, so the package installed from the server's tarball needs only its runtime dependencies. Build before packing.
