# Personal Engine

The personal engine runs a single-user Workforce on your computer, so its workers can use the AI subscription you are signed in to with the Codex CLI on your registered machine. It serves the engine and Excelsior on `http://127.0.0.1:8085` and keeps its SQLite database, generated keys and sign-in in `~/.workforce/personal`.

On first start it creates:

- the owner `developer`, whose generated password is in `~/.workforce/personal/login-password`;
- a **Development coordinator** worker on the `subscription-openai` model, which runs on the first machine you register;
- the flows in `examples/personal/personal.yaml`:
    - **Workflow Management**, which uses the [workflow management tool](flows/tools/workflow-management-tool.md);
    - **Workforce Development**, which sends coding tasks to your machine with the [workforce agent tool](flows/tools/workforce-agent-tool.md).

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

## Register your machine

The coordinator's Codex sessions, and the coding runs it starts, run on a machine you register. Install Codex, its ACP program and the agent, and sign in to Codex:

```sh
npm install --global --prefix "$HOME/.workforce/personal/agent" @openai/codex @agentclientprotocol/codex-acp ./workforce-server/dist/workforce-agent.tgz
export PATH="$HOME/.workforce/personal/agent/bin:$PATH"
codex login status
```

If Codex asks you to authenticate, run `codex login` and choose **Sign in with ChatGPT**.

In Excelsior, create a pairing code under **Coding sessions → Register machine**. Then register the checkout you work in and start the agent. Use the **Workforce Development** flow id the engine prints at startup:

```sh
export PATH="$HOME/.workforce/personal/agent/bin:$PATH"
workforce-agent register --server http://127.0.0.1:8085/workforce-api --workspace /path/to/checkout --config "$HOME/.workforce/personal/agent.json"
workforce-agent start --config "$HOME/.workforce/personal/agent.json" --auto-flow <development flow id> --provider codex --build-profile workforce-development
```

Restart the engine once after registering your first machine: the **Development coordinator** then runs on it. To use another machine, choose it on Excelsior's **Workers** page.

Ask for a repository change in the **Workforce Development** channel. The coordinator sends it to Codex on your machine and posts the result. The `workforce-development` build profile builds the repository, commits the verified change and publishes the new Excelsior build. When a change touches the engine itself, the supervised engine (`start:personal`) restarts once it is idle.

## Use an existing engine

To use subscription workers on an engine you already run, see [subscription models](workers/ai-worker.md#subscription-models).
