# Workforce Agent Tool

A **workforce-agent-tool** sends coding tasks to Claude Code or Codex on a person's own registered machine.

## Registering a machine

In Excelsior, open **Coding sessions → Register machine** and name the machine. Excelsior shows a one-time pairing code that expires after ten minutes, and the commands to install the agent package that the Workforce server serves at `/coding-agent/workforce-agent.tgz`. Install Node.js 20.17 or later and sign in to `claude` or `codex` on that machine, then register it from the project directory and keep `workforce-agent start` running. See the [agent's README](https://github.com/workforce-oss/workforce/tree/main/workforce-agent) for its commands.

A machine belongs to the person who registered it and only runs that person's tasks. From Excelsior you can open terminals on it, choose a default machine, provider and models, and revoke it.

## Schema

```yaml
tool:
  name: Development
  type: workforce-agent-tool
  channel: My Channel
  variables:
    build_profile: string, optional # A profile the machine must support. The machine then builds and commits locally and reports a verified commit.
    timeout_minutes: number, optional # How long a claimed run may take. Defaults to 35.
```

## Functions

| Function | Description |
| --- | --- |
| `run_coding_task` | Queues the brief for the task owner's machine and waits for the result. Optional `provider` (`codex` or `claude`) and `model` override the owner's defaults. Requires an authenticated native channel and a conversation with one person. |
| `request_coding_task` | Posts a card asking a person to do the work and report the result in Excelsior. |
| `read_coding_task` | Returns a run's status and result. A worker can only read runs requested in its own task. |

The task owner can follow a run's console output in Excelsior. Nobody else can see it.

## API

| Route | Description |
| --- | --- |
| `/orgs/:orgId/coding-agents` | The signed-in user's machines: list, pair (`POST { name }`), read, rename and revoke (`DELETE`). `GET` and `PUT /preferences` hold the default machine, provider and models. |
| `/orgs/:orgId/coding-runs` | Runs, filtered by `channelId` or `taskExecutionId`. `GET /:id/output` returns the console output to the run's owner. `POST /:id/result` completes a manual run. |
| `/coding-agent` | The machine API, authenticated with the machine's device token: `POST /register`, `POST /runs/claim`, `POST /runs/:id/progress` and `POST /runs/:id/finish`. |
| `/coding-agent/connect` | The machine's websocket. The server tells the machine when a run is waiting and relays terminal traffic. |
| `/coding-agent/terminal/:orgId/:agentId` | A browser terminal on one of the user's machines. |
