# Native CI

**Status: built.** Steps 1–5 are done.

Workforce runs checks and deployments for its own [Git repositories](NATIVE_GIT.md). A push or a pull request starts the jobs a repository's `.workforce/ci.yaml` names. A registered machine that has the repository and the job's tags runs the job's script, read from the commit, in a fresh worktree, and the results show on the pull request. A deployment is a job that runs when a branch changes. For the personal engine, that job builds the merged commit into a release, switches to it and restarts the engine, and goes back to the previous release if the new one isn't healthy.

## Decisions

Made on 2026-12-10:

1. A repository's jobs are defined in the repository, in `.workforce/ci.yaml`, so a change to them is reviewed in a pull request like any other change.
2. Jobs run on machines, not in the engine. Any connected machine of the organization that has the repository and the job's tags can run it. The server can ask a machine to run job `build` of a repository at a commit, never to run a command it chose: the machine reads the job's script from that commit.
3. Changed on 2026-12-12: a job carries its own script (`run`) and tags, and machines have tags, set by their owners in Workforce. Machines no longer have build profiles. Until then a job named a build profile that each machine defined, which put the repository's build and deploy commands in the machines' registration files.
4. The personal engine runs as a background service from release folders under `~/.workforce/personal/releases`, apart from the owner's checkout, so a deployment never touches work in progress.

## Pieces

| Piece | Where | Role |
|---|---|---|
| Job definitions | `.workforce/ci.yaml` in the repository | Jobs: when each runs (`pull_request`, `push` to some branches), its script and variables, the tags a machine needs to run it, and its timeout. Read at the commit being checked. |
| Machine tags | `coding_agents.tags` (core), Excelsior's Machines page | The tags the machine's owner gave it. |
| Check run records | `git_check_runs` (core) | One run of one job on one commit: repository, job, the job's tags, event, branch, commit, pull request, machine, status (`queued`, `running`, `passed`, `failed`, `cancelled`, `error`), exit code, the end of its output, and when it was queued, started and finished. |
| Check manager | `CheckManager` (core, `git/`), in the Git component | Starts runs from `git.push` and `git.pull_request` events, gives each to a machine, cancels runs a newer commit replaces, and records results. |
| Check events | `git.check_run` subject | A run was queued, started or finished. |
| Machine protocol | the existing machine WebSocket | `check-run` and `check-cancel` to the machine; `check-started`, `check-finished` back. |
| Agent | `workforce-agent` `Checks` | Fetches the commit, checks it out into `checks/<run id>` next to the registration file, reads the job from the commit's ci.yaml (`Build.job`, with core's parser), runs its script, removes the worktree, and reports. |
| Check API | `/orgs/:orgId/git-repositories/:id/check-runs` (core router, on the Git component) | Runs of a commit, a branch or a pull request; one run with its output; rerun and cancel. |
| Excelsior | pull request page, repository page | A pull request's checks with their output, rerun and cancel; each branch's recent runs, deployments included. |
| Personal engine service | `workforce-server/scripts/personal-service.mjs` | Installs the personal engine as a launchd agent, `dev.workforce.engine`, running `releases/current`. |
| Personal deployment | `workforce-server/scripts/deploy-personal.mjs` | The deploy job's script: builds a release, switches to it, restarts the engine, and rolls back if it isn't healthy. |

## Contract

1. **Job definitions.** `.workforce/ci.yaml`:

   ```yaml
   jobs:
     build:
       on: [pull_request]
       required: true
       run: |
         yarn install --frozen-lockfile --prefer-offline
         npm run build
     deploy:
       on:
         push: [v2]
       tags: [personal-engine]
       env:
         TARGET: personal
       run: node workforce-server/scripts/deploy-personal.mjs
       timeout_minutes: 45
   ```

   - `on` is `pull_request` (pull requests into any branch, or `pull_request: [branches]` for some target branches), `push: [branches]`, or both. A branch is a name or a pattern with `*`.
   - `run` is the job's script, run with `sh -e` in the repository's root, so it stops at the first command that fails.
   - `env` (optional) sets variables for the script.
   - `tags` (optional) are the tags a machine must all have to run the job. A job without tags runs on any machine with the repository, so give a deployment a tag only its target machine has.
   - `timeout_minutes` is 30 by default, at most 120.
   - `required: true` makes a `pull_request` job required: a pull request merges into a branch only once the job has passed on its source commit. Which jobs are required is read from the file at the target branch, so a pull request can't drop its own requirement. A change to them applies once it merges.
   - The file is read at the commit being checked: for a pull request, its source commit. A file that doesn't parse gives one failed run, named `ci.yaml`, with the error. A repository without the file has no checks.
2. **Starting runs.**
   - A push starts the `push` jobs matching each updated branch, at its new commit. Deleting a branch starts nothing.
   - A pull request opened, updated or reopened starts the `pull_request` jobs matching its target branch, at its source commit. A merge is a push to the target branch, so it starts that branch's `push` jobs.
   - A job runs once per commit and event: pushing a branch that already ran a job at that commit doesn't run it again.
   - A newer commit replaces older ones. When a branch or a pull request moves on, its queued and running runs for older commits are cancelled.
3. **Machines.**
   - A run goes to a connected machine of the organization whose owner can push to the repository, which reported the repository, and which has all of the job's tags. The machine running the fewest jobs gets it, and a machine runs one job at a time.
   - A machine's owner sets its tags on Excelsior's Machines page (`PUT /orgs/:orgId/coding-agents/:id` with `tags`).
   - Without such a machine the run stays queued. It's given out when one connects, reports its repositories or gets new tags, never by polling.
   - The machine fetches the commit with its own Git credentials, as its owner.
   - Workforce sends the job's name, not its script. The machine reads the job from `.workforce/ci.yaml` at the commit it checked out, and runs its script with the job's `env` and with `WORKFORCE_CHECK_RUN`, `WORKFORCE_COMMIT`, `WORKFORCE_BRANCH` and `WORKFORCE_EVENT` set.
   - A machine that disconnects keeps running its job and reports the result when it reconnects. That's what lets a deployment restart the engine it reports to. A machine that's gone for longer than the job's timeout has its run marked `error`.
4. **Results.** The run keeps the last 64 KiB of its output. `passed` and `failed` follow the exit code. `error` means the job didn't run to the end: the commit had no such job, the fetch failed, the run timed out or the machine was lost. Each change is published on `git.check_run`.
5. **Pull requests.** A pull request shows the runs of its current source commit, with its required jobs marked.
   - Its mergeability lists each required job with its latest run on the source commit (`requiredChecks`). A required job that hasn't passed there, whether it is waiting, running, failed or hasn't run, makes it unmergeable, and the reason names the job. A merge is refused with that reason.
   - A rerun that passes counts: the latest run of each job decides.
   - A target branch whose `ci.yaml` doesn't parse requires nothing, so the pull request that fixes the file can merge. The pull request's own runs show the problem.
6. **Flows.** A required check that fails (a nonzero exit code) on an open pull request's current source commit is published as `check_failed` on `git.pull_request`, with the run's id and the person the pull request belongs to (`ownerId`): its author, or the owner of the machine of the worker that opened it. A task the failure triggers is for that person, which a subscription worker needs: it only works on tasks for its machine's owner. The `git-pull-request-resource` makes it a version of the pull request, so a task the resource triggers can fix it. A worker reading the pull request sees what happened, its required checks and the end of each failed one's output, with the lines before that end that mention errors, since a build may go on past its first failure. The personal engine's **Workforce Development** flow has such a task, **Follow up on pull requests**, on a resource with `activity: feedback`: it checks out the pull request's branch, fixes what a failed check or a comment asks for, and pushes, which runs the checks again. After two fixes for the same check it stops and asks the owner.
7. **Personal engine deployment.**
   - The engine runs `~/.workforce/personal/releases/current`, a link to one release folder, as the launchd agent `dev.workforce.engine` (a systemd user unit, `workforce-engine.service`, on Linux). Its data (database, keys, repositories) stays in `~/.workforce/personal`. The first deploy, `deploy-personal.mjs --install`, sets up the service.
   - The repository's `deploy` job runs on pushes to `v2`, on the machine its owner tagged `personal-engine`.
   - The script exports the commit into `releases/<commit>`, installs dependencies and builds what the engine runs there, and backs the database up to `backups/<time>.sqlite` with SQLite's online backup. It then points `current` at the new release and restarts the service.
   - If a new engine process doesn't answer `/health` within 90 seconds, it points `current` back, restarts the service and fails the run.
   - The three newest releases are kept.
   - The owner's checkout isn't touched. Merged work reaches it with `git pull personal v2`, as before.

## Steps

Each step is one commit, reviewed before the next.

1. **Check runs.** (Done.) `ci.yaml`, `git_check_runs`, the check manager and events, the machine protocol and the agent's check worktrees, and the check API. The agent is updated.
2. **Excelsior.** (Done.) Checks on the pull request page, with output, rerun and cancel, and recent runs on the repository page.
3. **Personal deployment.** (Done.) The engine service and the deployment script, and this repository's own `.workforce/ci.yaml` with `build` and `deploy` jobs. The running engine moves to the service, with a first release built from `v2`.
4. **Required checks and flows.** (Done.) Required jobs on merges, and failed checks as pull request activity.
5. **Jobs in the repository.** (Done.) A job's `run`, `env` and `tags` replace its build profile; machines get tags, set on Excelsior's Machines page; the coding tool's `build_job` replaces `build_profile`; `SchemaManager` upgrades existing databases.

## Known limits

- Anyone who can push a branch to a repository can change its jobs' scripts on that branch, and so run commands on the machines that run them. A build already runs the repository's own scripts, so this asks no more trust than before. A deployment's tag keeps it on its own machine, but a branch can still name that tag.
- A deployment without registered machines has no CI. Runners hosted by Workforce could come later.
- Pull request checks run on the source commit, not on the result of merging it into the target.
- Required checks gate merges through the pull request. A push straight to the target branch, including one that merges a pull request by hand, isn't checked first.
- Only a failed run is news for flows. A run that stops with `error` (timed out, machine lost, missing job) blocks the merge but doesn't trigger a task, since the fix is rarely in the code.
- The database only gains tables on start (`sequelize.sync`). A release that changes existing tables needs an upgrade in `SchemaManager` (core, `manager/`), which runs before it on each start. The backup taken before each deployment makes a bad one recoverable.
- Only the end of a run's output is kept, and it shows once the run finishes. Live output can come later.
