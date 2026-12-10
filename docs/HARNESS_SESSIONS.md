# Harness Sessions

A session worker does a task in an agent harness (Claude Code, Codex, opencode, Antigravity) running on a machine its owner registered. The harness runs the conversation: context, compaction, reasoning, streaming and its own built-in tools. Workforce still assigns the task, decides who may take part, supplies the task's functions and decides when the task is done.

This replaces the turn queue (`coding_turns`), in which Workforce sent the whole conversation to a one-shot CLI call each turn.

## Pieces

| Piece | Where | Role |
|---|---|---|
| Session record | `worker_sessions` (core) | One per task execution: the worker, the machine, the session token's digest, the fixed function list and the harness's session id. |
| Task MCP endpoint | `POST /worker-sessions/mcp` (core router, mounted by the REST API) | Streamable-HTTP MCP server, stateless. Authenticates with the session token and serves only that session's functions. |
| Session calls | `worker.session.call` / `worker.session.result` subjects | Carry a function call from the REST API to the engine that runs the worker, and its result back. |
| ACP session manager | `workforce-agent` | Starts, prompts, cancels and resumes the harness over ACP, and relays its output. |

## Contract

1. **Opening.** When a session worker takes a task, the engine computes the task's functions (the same list an AI worker gets: tool functions, `query_documentation`, subtask functions and the completion function), stores them with a new session token's digest, and asks the worker's machine to open a session. The token travels only to that machine.
2. **The harness session.** The machine calls ACP `session/new` with the task's working folder and one MCP server: `{ type: "http", name: "workforce", url: <api>/worker-sessions/mcp, headers: [Authorization: Bearer <token>] }`. It turns off the harness's own extras:
    - Claude Code: `_meta.claudeCode.options = { settingSources: [], strictMcpConfig: true }`.
    - Codex: `CODEX_CONFIG` with apps, plugins, image generation and web search off.
3. **Modes.** Each harness keeps its own automatic mode (Claude Code `auto`, Codex `agent`). Workforce does not gate the harness's tools; the ACP client approves any permission request it receives.
4. **Fixed functions.** The function list does not change during a session: Codex ignores `tools/list_changed`. Functions that only make sense later return an explanation instead of disappearing.
5. **Calls.** `tools/call` on the endpoint publishes a session call. The engine runs it through the worker exactly as it runs an AI worker's function call (`ToolBroker.execute`, so secret references are resolved and masked; documentation queries; subtasks), and the endpoint returns the result as text. A failed call returns an MCP error result, not a protocol error.
6. **Completion.** Calling the completion function ends the task with its arguments as the output and closes the session. A closed session's token stops working.
7. **Messages.** Messages in the task's channel are sent to the harness with `session/prompt`; the harness's replies are relayed to the channel. A message that arrives mid-turn waits for the turn to end.
8. **Ownership.** A session runs only on its worker's machine and only for tasks whose only participant is the machine's owner, as subscription turns do today.
9. **Resuming.** The machine keeps the harness session id. After a restart it calls `session/load` with the same MCP server.

## Known limits

- Long-running functions (subtasks, coding runs) hold the MCP request open. Codex's default MCP tool timeout is 60 seconds, so the machine raises it for the `workforce` server.
- Several engines would each answer a session call. The deployments today run one engine.
- The harness's own tool use is not recorded in Workforce; only calls to Workforce functions are.
