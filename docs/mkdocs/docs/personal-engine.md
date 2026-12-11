# Personal Engine

The personal engine runs a single-user Workforce on your computer, so its workers can use the AI subscription you are signed in to with the Codex CLI on your registered machine. It serves the engine and Excelsior on `http://127.0.0.1:8085` and keeps its SQLite database, generated keys and sign-in in `~/.workforce/personal`.

On first start it creates:

- the owner `developer`, whose generated password is in `~/.workforce/personal/login-password`;
- a **Development coordinator** worker on the `subscription-openai` model, which runs on the first machine you register;
- a Git repository, `workforce`, hosted by the engine and seeded from your checkout's current commit as `v2`;
- the flows in `examples/personal/personal.yaml`:
    - **Workflow Management**, which uses the [workflow management tool](flows/tools/workflow-management-tool.md);
    - **Workforce Development**, whose coordinator codes in a worktree of the `workforce` repository on your machine, pushes a branch and opens a pull request. It follows up on its pull requests: a comment, a review or a failed build sends it back to the branch to fix it.

Their chat channels only accept the owner. Later starts keep the edits you make in Excelsior.

## Start the engine

From the repository root:

```sh
yarn install --frozen-lockfile
npm run build
PUBLIC_URL=/excelsior npm run build -w excelsior
npm run start:personal -w workforce-server
```

Open [Excelsior](http://127.0.0.1:8085/excelsior/) and sign in as `developer`.

## Run it in the background

The engine can run as a background service of your user (a launchd agent on macOS, a systemd user unit on Linux) from a release: a build of one commit in `~/.workforce/personal/releases`, apart from your checkout. Stop an engine you started by hand, then deploy your checkout's commit once with `--install`:

```sh
node workforce-server/scripts/deploy-personal.mjs --install
```

It builds the commit into `releases/<commit>`, points `releases/current` at it and starts the service, which writes to `~/.workforce/personal/engine.log`. `node workforce-server/scripts/personal-service.mjs status` shows what runs; `restart` and `uninstall` do what they say. Building the next release with `--build-only` before stopping the hand-started engine keeps the switch short.

## Register your machine

The coordinator's Codex sessions run on a machine you register, in a worktree of the `workforce` repository. Install Codex, its ACP program and the agent, and sign in to Codex:

```sh
npm install --global --prefix "$HOME/.workforce/personal/agent" @openai/codex @agentclientprotocol/codex-acp ./workforce-server/dist/workforce-agent.tgz
export PATH="$HOME/.workforce/personal/agent/bin:$PATH"
codex login status
```

If Codex asks you to authenticate, run `codex login` and choose **Sign in with ChatGPT**.

In Excelsior, create a pairing code under **Coding sessions → Register machine**. Register the machine, add the engine's `workforce` repository (the engine prints its clone URL at startup), and run the agent in the background:

```sh
export PATH="$HOME/.workforce/personal/agent/bin:$PATH"
workforce-agent register --server http://127.0.0.1:8085/workforce-api --workspace "$HOME"
workforce-agent repo add <workforce repository clone URL>
workforce-agent service install
```

`repo add` clones the repository into `~/.workforce-agent/repositories`, signing in with the machine's own registration. The flow's coding tool runs the build profile `workforce` before each push. Add it to that checkout in `~/.workforce-agent/config.json`:

```json
"buildProfiles": { "workforce": { "command": ["sh", "-c", "yarn install --frozen-lockfile --prefer-offline && npm run build"] } }
```

Restart the engine once after registering your first machine: the **Development coordinator** then runs on it. To use another machine, choose it on Excelsior's **Workers** page.

Ask for a repository change in the **Workforce Development** channel. The coordinator works in a fresh worktree of `v2`, builds it, pushes a branch and opens a pull request into `v2`, which you review and merge on Excelsior's **Repositories** page. Bring merged work into your own checkout by pulling from the repository:

```sh
git remote add personal <workforce repository clone URL>
git pull personal v2
```

Git asks for a password: create a personal access token on the **Repositories** page and use it.

## Deploy merged work

The repository's `.workforce/ci.yaml` builds each pull request into `v2` with the `workforce` profile, and a pull request merges only once that build has passed on its latest commit. It also deploys `v2` to the engine with the `deploy-personal` profile whenever it changes ([native CI](https://github.com/workforce-oss/workforce/blob/v2/docs/NATIVE_CI.md)). The engine must run as a service. Add the profile to the `workforce` checkout in `~/.workforce-agent/config.json`:

```json
"deploy-personal": { "command": ["node", "workforce-server/scripts/deploy-personal.mjs"] }
```

A merge then builds the new `v2` into a release on your machine, backs up the database to `~/.workforce/personal/backups`, switches the engine to the release and restarts it. If the engine isn't healthy within 90 seconds, the deploy switches back to the previous release and fails. The pull request page shows each check with its output, and the repository page shows the latest deploys. The three newest releases are kept. A release that changes existing database tables still needs a migration by hand: the engine only adds tables.

## Use an existing engine

To use subscription workers on an engine you already run, see [subscription models](workers/ai-worker.md#subscription-models).
