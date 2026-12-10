# Harness Sessions

A session worker does a task in an agent harness (Claude Code, Codex, opencode, Antigravity) running on a machine its owner registered. The harness runs the conversation: context, compaction, reasoning, streaming and its own built-in tools. Workforce still assigns the task, decides who may take part, supplies the task's functions and decides when the task is done.

This replaces the turn queue (`coding_turns`), in which Workforce sent the whole conversation to a one-shot CLI call each turn.

## Pieces

| Piece | Where | Role |
|---|---|---|
| Session record | `worker_sessions` (core) | One per task execution: the worker, the machine, the session token's digest, the fixed function list and the harness's session id. |
| Task MCP endpoint | `POST /worker-sessions/mcp` (core router, mounted by the REST API) | Streamable-HTTP MCP server, stateless. Authenticates with the session token and serves only that session's functions. |
| Session calls | `worker.session.call` / `worker.session.result` subjects | Carry a function call from the REST API to the engine that runs the worker, and its result back. |
| Session commands | `coding-agent.session.command` subject → relay → machine | `session-open` (with a new token each time), `session-prompt`, `session-cancel`, `session-close`. |
| Session events | machine → relay → `coding-agent.session.event` subject | `session-opened` (the harness's session id), `session-text`, `session-tool`, `session-turn-ended`, `session-failed`. The relay drops events for sessions that are not active on that machine. |
| ACP session manager | `workforce-agent` (`HarnessSessions`) | One harness process per session in the registered workspace. Opens, prompts, cancels and resumes it over ACP and relays its output. |

## Contract

1. **Opening.** When a session worker takes a task, the engine computes the task's functions (the same list an AI worker gets: tool functions, `query_documentation`, subtask functions and the completion function), stores them with a new session token's digest, and asks the worker's machine to open a session. The token travels only to that machine.
2. **The harness session.** The machine starts the harness's ACP program in the registered workspace and calls `session/new` with one MCP server, `workforce`, at `<api>/worker-sessions/mcp` with `Authorization: Bearer <token>`. It turns off the harness's own extras:
    - Claude Code (`claude-agent-acp`): the server in `session/new`, and `_meta.claudeCode.options = { settingSources: [], strictMcpConfig: true }`.
    - Codex (`codex-acp`): Codex only takes a tool timeout from its configuration, so the server is defined in `CODEX_CONFIG` (`mcp_servers.workforce` with `url`, `http_headers` and `tool_timeout_sec`) instead of `session/new`. The same configuration turns off apps, plugins, image generation and web search.
    - opencode (`opencode acp`): the server in `session/new`.
3. **Modes.** Each harness keeps its own automatic mode (Claude Code `auto`, Codex `agent`). Workforce does not gate the harness's tools; the ACP client approves any permission request it receives.
4. **Fixed functions.** The function list does not change during a session: Codex ignores `tools/list_changed`. Functions that only make sense later return an explanation instead of disappearing.
5. **Calls.** `tools/call` on the endpoint publishes a session call. The engine runs it through the worker exactly as it runs an AI worker's function call (`ToolBroker.execute`, so secret references are resolved and masked; documentation queries; subtasks), and the endpoint returns the result as text. A failed call returns an MCP error result, not a protocol error.
6. **Completion.** Calling the completion function ends the task with its arguments as the output and closes the session. A closed session's token stops working.
7. **Messages.** Messages in the task's channel are sent to the harness with `session/prompt`; the harness's replies are relayed to the channel. A message that arrives mid-turn waits for the turn to end.
8. **Ownership.** A session runs only on its worker's machine and only for tasks whose only participant is the machine's owner, as subscription turns do today.
9. **Resuming.** Workforce keeps the harness's session id. Reopening a session sends it with a new token; the machine starts a new harness process and calls `session/load`, without relaying the replayed history. If loading fails it starts a new harness session.

## Installing harnesses

`workforce-agent start` lists the harnesses it found. Each needs its ACP program on PATH and its CLI signed in:

```sh
npm install --global @agentclientprotocol/claude-agent-acp   # Claude Code, signed in with claude auth login
npm install --global @agentclientprotocol/codex-acp          # Codex, signed in with codex login
npm install --global opencode-ai                             # opencode, with its own provider keys
```

## Known limits

- Long-running functions (subtasks, coding runs) hold the MCP request open, for up to two hours. Codex's default MCP tool timeout is 60 seconds; the machine raises it to two hours (checked with a 75-second call). Claude Code gets `MCP_TOOL_TIMEOUT`.
- Events a machine reports while its relay connection is down are lost.
- Several engines would each answer a session call. The deployments today run one engine.
- The harness's own tool use is not recorded in Workforce; only calls to Workforce functions are.
