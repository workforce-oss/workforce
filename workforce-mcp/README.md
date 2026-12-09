# workforce-mcp

An MCP stdio server over the Workforce API. It lets an MCP client list channels and workflows, draft workflows, read and send channel messages, share a workflow card and read cards. All calls go through `workforce-api-client` with the configured access token, so the client sees what that user can see in Excelsior.

## Build

From the repository root:

```sh
yarn install --frozen-lockfile
yarn workspace workforce-core build
yarn workspace workforce-api-client build
yarn workspace workforce-mcp build
```

Run the tests with `yarn workspace workforce-mcp test`.

## Configure an MCP client

```json
{
  "mcpServers": {
    "workforce": {
      "command": "node",
      "args": ["/absolute/path/to/workforce/workforce-mcp/dist/index.js"],
      "env": {
        "WORKFORCE_API_URL": "http://localhost:8084/workforce-api",
        "WORKFORCE_ORG_ID": "<organization UUID>",
        "WORKFORCE_TOKEN_FILE": "/absolute/path/to/private/workforce-token"
      }
    }
  }
}
```

- `WORKFORCE_API_URL`: the Workforce API. It must use HTTPS, or HTTP on a loopback host (`localhost`, `127.0.0.1`, `[::1]`).
- `WORKFORCE_ORG_ID`: the organization UUID.
- `WORKFORCE_TOKEN_FILE`: a private file containing only the access token. The server re-reads it on every call, so a renewed token takes effect immediately. Alternatively, set `WORKFORCE_ACCESS_TOKEN`.
- `WORKFORCE_EXCELSIOR_URL` (optional): Excelsior's URL when it is not served at `/excelsior/` on the API's origin.

## Tools

Channel tools take the channel's `flowId` along with its `channelId`. `list_channels` returns both.

- `list_channels`: channels in the organization, with the workflow (`flowId`, name, status) each belongs to.
- `list_workflows`: workflows in the organization (id, name, description, status).
- `get_workflow`: a workflow's tasks, channels and connections, with names instead of ids.
- `create_workflow_draft`: creates an inactive workflow with a native chat channel and one task per ordered step.
- `get_messages`: a channel's timeline, oldest first; pass `before` (a message id) for older entries and `threadId` for one thread.
- `get_provider_history`: imports a page of Slack or Discord history (`threadId` for replies, `cursor` for the next page).
- `send_message`: sends text through a channel; `replyTo` answers in a thread and reusing `requestId` makes retries safe.
- `show_workflow`: posts a workflow card to a channel and returns its Excelsior link.
- `read_card`: reads a timeline message's card: the workflow, the form, or the coding run.

Forms are created only by the `workforce-collaboration-tool` inside a running task, so there is no tool to open one. `read_card` returns a form's answers. Private answers (secret fields, and fields the person marked private) are `{{secret:<id>}}` references: the values stay in Workforce's secret manager and are never returned to any client.
