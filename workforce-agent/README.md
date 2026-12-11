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

A running agent picks up changes without a restart and reports the list to Workforce, names and build profile names only, never paths; Excelsior shows it on the machine's page. Only one checkout of a repository can be registered. Checkouts can only be added on the machine itself.

### Coding tasks

When a task uses a flow's coding tool, Workforce asks the machine for a worktree of that repository: a detached checkout of the base branch in `worktrees/<workspace id>` next to the registration file. The task's harness session works there, pushes go to a branch Workforce names, and the worktree is removed when the task ends. Work that never reached origin is kept on a local branch, `workforce/<workspace id>`, in the checkout. Commits use this machine's Git `user.name` and `user.email`.

### Build profiles

A coding tool can name a build profile that must pass before each push. Profiles belong to a repository in the registration file, as a command without a shell and optional environment variables:

```json
{"repositories":[{"path":"/Users/me/git/app","buildProfiles":{"build":{"command":["npm","run","build"],"env":{"CI":"true"}}}}]}
```

The command runs in the task's worktree, which starts without installed dependencies: a profile for a Node.js project usually installs them first, for example `["sh", "-c", "yarn install --frozen-lockfile --prefer-offline && npm run build"]`. A failed build stops the push and reports the end of its output; it may run for up to 30 minutes. A registration written before repositories, with a top-level `buildProfiles`, is read as its workspace's checkout with those profiles; their old `branch` and `publish` fields are ignored.

See also [Coding Tool](../docs/CODING_TOOL.md).

### Check runs

A Workforce repository's `.workforce/ci.yaml` names jobs that run on pushes and pull requests, each with a build profile ([Native CI](../docs/NATIVE_CI.md)). Workforce gives a job to a connected machine of the organization that has the repository and the profile, one at a time. The agent fetches the commit, checks it out into `checks/<run id>` next to the registration file, runs the profile there with `WORKFORCE_CHECK_RUN`, `WORKFORCE_COMMIT`, `WORKFORCE_BRANCH` and `WORKFORCE_EVENT` (`push` or `pull_request`) set, removes the worktree and reports the exit code with the last 64 KiB of output. A run keeps going while the agent is disconnected and reports when it reconnects. Worktrees left by an agent that stopped mid-run are removed when the next one starts.

## Protocol

The agent talks to the server through `CodingAgentDeviceAPI` (`workforce-api-client`) and one WebSocket:

- `POST /coding-agent/register` with the pairing code as the bearer token returns `{ id, token }`. The other calls use the device token.
- `WS /coding-agent/connect`: the agent sends `{ token }`; the server answers `{ success: true, message, connectionId }`. Close code 1008 means the registration was revoked or is invalid (the agent exits); 1013 means the server still sees a previous connection (the agent reconnects with backoff). Afterwards the server sends `{ peerId, payload }` (terminal traffic from a browser; `{ type: "detach" }` when that browser leaves), turn notices, and harness session, worktree and check run commands, and the agent sends `{ peerId, payload }` (`"*"` addresses every browser). On each connection, and when its list changes, the agent sends `{ type: "repositories", repositories: [{ repository, buildProfiles }] }`; each report replaces the last. After it, and after the results it held while disconnected, comes `{ type: "checks-held", checkRunIds }`, the check runs it still has. The server sends `check-run` and `check-cancel`; the agent answers `check-started` and `check-finished` (`exitCode`, or `error` when the job didn't run to the end, and `output`).
- `POST /coding-agent/turns/claim` with `{ connectionId, providers }` returns the next turn a subscription worker sent the machine, or 204, and `POST /coding-agent/turns/:id/finish` with `{ connectionId, failed, output }` answers it.

## Development

```sh
yarn workspace workforce-agent build   # type-check, then bundle src/index.ts to dist/index.js
yarn workspace workforce-agent test    # mocha specs in tests/
node workforce-agent/dist/index.js --help
```

The build bundles the device API client into `dist/index.js`, so the package installed from the server's tarball needs only its runtime dependencies. Build before packing.
