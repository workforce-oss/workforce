# Coding Tool

**Status: proposal.** Nothing here is built yet. It describes how the coding tool (`coding-tool`) changes now that workers code in agent harnesses on registered machines ([Harness Sessions](HARNESS_SESSIONS.md)).

## Intent

A development task is an ordinary flow task. Its spec is its prompt, and its inputs and triggers feed it what it works from: a ticket from a tracker, resources, the channel's messages. The coding tool is configured on that flow with one repository and handles the parts of the task that touch code:

- a workspace for the task, made when the task starts and removed when it ends;
- the task's branch, and pushing to it;
- a way for a person to work in the same workspace.

The tool never decides what to build; the task does. The worker does the coding.

The tool did this before, with a VS Code container per task and an API for editing files that a model without file access could use (`executeStep`, projects, reference projects). A harness edits files itself and the owner's machine replaces the container, so what stays is the lifecycle around the code.

## Decisions

Made on 2026-12-10:

1. Each task gets a **git worktree** of the machine's checkout of the flow's repository, not a fresh clone. It's quick and needs no repository credentials in Workforce.
2. **Registered machines replace the container** (remote mode, the Kubernetes operator and the extension server). The machine is the worker's `machine` setting.
3. **`workforce-agent-tool` is folded into the coding tool** and then retired, together with coding runs (`coding_runs`) and their UI.
4. **No pull requests.** The coding tool stops at the pushed branch. Pull requests belong to the pull request resources and the engine, including Workforce's own ([Native Git](NATIVE_GIT.md)).
5. **The build comes from the repository.** Before a push the tool can run a job of the repository's `.workforce/ci.yaml` ([Native CI](NATIVE_CI.md)) in the task's worktree. Machines had build profiles for this until check jobs moved into repositories (2026-12-12); a machine now has only its checkouts and its tags.
6. **A machine serves several repositories.** Registration changes to allow it (see [Repositories](#repositories)).

## Repositories

Today a machine registers one directory (`--workspace`), and coding runs and terminals start there. A machine now registers any number of **checkouts**, and keeps one **home** directory for work that isn't about a repository.

- **Registration file.** `workspace` stays as the home directory: terminals and harness sessions of tasks without a coding tool start there. A new `repositories` list holds checkouts, each with its path:

  ```json
  {
    "workspace": "/Users/me",
    "repositories": [
      { "path": "/Users/me/git/app" },
      { "path": "/Users/me/git/api" }
    ]
  }
  ```

  A registration written before this change, whose workspace is a git checkout, is read as that checkout plus the same directory as home. Build profiles that older registrations carry are ignored, and dropped when the agent next writes the file.
- **Identity comes from git.** A checkout is known by its `origin` URL, normalized to `host/owner/repo`: no scheme, user or `.git`, and `git@host:owner/repo` read the same as `https://host/owner/repo`. The tool's `repository` setting is normalized the same way. Nobody types a repository name for a path, so a checkout can't claim to be a repository it isn't. Two checkouts with the same origin are refused.
- **Managing checkouts.** `workforce-agent repo add <directory>` adds an existing checkout. `workforce-agent repo add <url>` clones into the agent's data directory first, with the owner's git credentials. `repo list` and `repo remove <directory or repository>` complete it. A running agent rereads the list when it changes and reports it again. Checkouts are only added on the machine; the server can't add one, because it could then make the machine clone or open any path.
- **Reported to Workforce.** On connect, and when the list changes, the machine reports each repository's normalized name, not its path. They are stored per machine in a new `coding_agent_repositories` table. A new table needs no change to `coding_agents`, which the server's `sync` wouldn't alter. Excelsior's Machines page lists each machine's repositories, and the coding tool can say early that a task's machine lacks the flow's repository.

## Pieces

| Piece | Where | Role |
|---|---|---|
| Task workspace record | `task_workspaces` (core), `WorkspaceManager` | One per task execution that uses a coding tool: the tool, the machine, the repository, the base branch, the worktree's path on the machine, the pushed branch and commit, and the status (`opening`, `open`, `closing`, `closed`, `failed`). `closing` is a close the machine hasn't confirmed, resent when it reconnects. |
| Workspace commands | `coding-agent.workspace.command` subject → relay → machine | `workspace-open`, `workspace-push`, `workspace-checkout`, `workspace-close`. Each carries a request id. |
| Workspace events | machine → relay → `coding-agent.workspace.event` subject | `workspace-opened` (the path and commit), `workspace-pushed` (branch, commit, build), `workspace-checked-out`, `workspace-closed` (any kept branch), `workspace-failed` (the request it answers, and why). The relay records each on the workspace. |
| Machine repositories | registration file (`repositories`), `coding_agent_repositories` (core) | The checkouts a machine serves, known by their normalized `origin`. The machine reports names, not paths. |
| Worktree manager | `workforce-agent` (`Worktrees`) | Makes, lists and removes task worktrees in the checkout of the task's repository. Runs the build job and pushes with the owner's own git credentials. |
| Coding tool | `objects/tool/impl/coding` | `initSession` opens the workspace; its functions push and share it; `workCompleteCallback` closes it. |

## Contract

1. **Settings.** The tool has:
   - `repository`: the repository the flow works on, such as `github.com/acme/app`;
   - `base_branch`: the branch each task starts from, `main` by default;
   - `build_job` (optional): a job of the repository's `.workforce/ci.yaml`, such as `build`, which must pass in the task's worktree before a push. The machine reads the job from the worktree, so the script comes from the repository, never from Workforce; the job's triggers and tags don't apply here;
   - `harness` (optional): the harness that codes for workers that don't run in one (item 6).

   There are no credentials. The machine pushes as its owner, with the git credentials it already has.
2. **Which machine.** The task's worker's `machine`. As for harness sessions, the machine's owner must be the task's only participant. A worker without a machine, or a task with other participants, fails at the first coding function with a message that says why.
3. **Opening.** `initSession` runs when the task starts, before the worker's first turn. It records the workspace and sends `workspace-open` with the task execution id, repository and base branch. The machine:
   - finds its checkout of the tool's repository, and fails with the `repo add` command to run if it has none;
   - fetches the base branch;
   - adds a detached worktree at `origin/<base_branch>`, under the agent's data directory, named after the task execution;
   - answers with its path.

   Opening a worktree that already exists returns it unchanged. A machine that is offline gets the open when it reconnects (item 9).
4. **Harness sessions work there.** `session-open` carries the task's workspace id (its first open workspace on that machine). When the machine holds that worktree, the harness session's working directory is the worktree; otherwise it is the machine's home directory. The machine picks the directory from its own worktrees, so the server never sends a path to run in. The first prompt tells the harness that it is in the task's worktree and must push only through `commit_and_push`, not with `git push`.
5. **Functions.** The tool serves these through the task's functions, so harness sessions get them on the task's MCP server:
   - `commit_and_push(branch_name, message)`:
     1. runs the build job in the worktree, if there is one, and stops if it fails;
     2. commits everything in the worktree;
     3. pushes to `origin` as a new branch.

     Workforce chooses the final name: the given name made safe, with a timestamp suffix if that branch exists, and never the base branch. It records the branch and commit on the workspace, and the response shows them, with a link when the repository is on a known host. Calling it again pushes new commits to the same branch.
   - `check_out_branch(branch_name)`: moves the worktree to an existing remote branch, to continue work begun elsewhere, such as a branch named in the ticket. It refuses when the worktree has uncommitted changes.
   - `get_collaboration_link()`: where the worktree is, and a link that opens it in VS Code on the machine (`vscode://file/<path>`). A link to a Workforce terminal in that directory comes later: terminals start in the machine's home directory today.
6. **Workers that don't run in a harness.** An API-model worker can't edit files, so it also gets `make_change(brief)`. That runs one turn of the tool's `harness` in the task's worktree, in a session with no Workforce functions, and returns the harness's summary and the changed files. This replaces `run_coding_task`; the change stays in the worktree until the worker calls `commit_and_push`. Harness-session workers don't get `make_change`: they edit the worktree themselves.
7. **People.** A person works in the same worktree through the collaboration link. This replaces `request_coding_task`: the worker sends the link with what it needs, and the person replies in the channel when they're done.
8. **Closing.** `workCompleteCallback` sends `workspace-close` when the task ends, however it ends. The machine removes the worktree. If it has commits or changes that weren't pushed, the machine commits them and keeps them on a local branch named after the workspace (`workforce/<workspace id>`) and the workspace records that branch, so nothing is lost.
9. **Resuming.** Worktrees are on disk, so they survive a restart of `workforce-agent`. On reconnect the machine reports the task worktrees it holds (`workspaces-held`), before `sessions-held`. The relay sends `workspace-open` for open workspaces the machine doesn't hold, `workspace-close` for closing ones, and `workspace-close` for held worktrees whose workspace has ended or is unknown.
10. **Read-only.** `read_only: true` keeps the workspace but leaves out `commit_and_push` and `make_change`.

## Steps

Each step is one commit, reviewed before the next.

1. **Machine repositories.** The registration file's `repositories`, `workforce-agent repo add/list/remove`, reading old registrations, the `coding_agent_repositories` table and the machine's report, and the repositories on Excelsior's Machines page. Build profiles move to their repository. Coding runs keep working until step 5, using the checkout at the home directory, so profiles keep `branch` until then.
2. **Machine worktrees.** (Done, with pushing and checkout on the machine.) Add workspace commands and events to `coding_agent`, the `task_workspaces` table, the relay's handling and resume, and the agent's `Worktrees`. Add `taskExecutionId` to `session-open`, and have `HarnessSessions` open in the task's worktree when there is one.
3. **Coding tool on machines.** (Done. The tool reports through its function results; a view of the workspace in Excelsior comes later.) Replace the tool's settings, schema and instance managers with the contract above (items 1–5 and 7–10). Excelsior's coding tool output shows the workspace: the branch, the last push, the collaboration links.
4. **Coding for API workers.** `make_change` over a session with no Workforce functions.
5. **Retire the old parts.** (Done: coding runs, `workforce-agent-tool`, coding preferences ("Agent settings"), `--auto-flow` and the build profile preset, `publish-personal.mjs` and the engine reload, and their UI and docs. The Workforce Development flow moved to the coding tool on a Workforce-hosted repository.) I'll list every removal for review before starting this step. Expected removals:
   - **core:** `workforce-agent-tool`; `coding_runs` and its router, run manager and broker events; the old schema (`api_schema.ts`) and `index_template.ts`, `instance_manager.ts`, `k8s_manager.ts`, `local_manager.ts`.
   - **agent:** the run loop (`runner.ts`, `coding_task.ts`). `verified_job.ts` is folded into `Worktrees`: its build-then-commit check becomes the build step of `commit_and_push`.
   - **Excelsior:** the coding-run card, console and result components and their store; the api-client's `CodingRunAPI`; the coding-run card in `workforce-mcp`.
   - **workforce-vscode:** `server/` and `vscode-host/` (the container, the operator and the browser controller). The extension stays only if its chat-beside-the-code view is still wanted; otherwise it goes too.

The turn queue (`coding_turns`) is separate: it goes once Antigravity is checked over ACP.
