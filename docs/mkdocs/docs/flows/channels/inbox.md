# Channel Inbox

Every channel keeps an **inbox**: the durable timeline that Excelsior shows for the channel. It records:

- messages people send from Excelsior,
- incoming messages from the channel's provider,
- the final replies of workers,
- provider history imported on request, and
- **cards** posted by tools: forms, shared workflows and coding runs.

Messages are grouped into **threads** by the provider's thread (a Slack `thread_ts`, a Discord thread, or a native chat `threadId`).

## Sending

A message written in the inbox is queued, then delivered by the engine that runs the channel, even when the REST API and the engine run in separate processes. The message then reaches tasks like any other message in the channel. Its status shows the delivery:

| Status | Meaning |
| --- | --- |
| `queued` | Waiting for the channel's engine. Queued messages are delivered when the engine starts the channel. |
| `sending` | Being published to the provider. |
| `sent` | Published. |
| `unconfirmed` | The provider did not confirm delivery, or the engine stopped mid-delivery. Check the provider before resending. |
| `received` | An incoming message. |

Sending is idempotent: repeat a request with the same message `id` to retry it safely.

## Providers

| Channel | Delivery and history |
| --- | --- |
| Native | Delivered to the conversation's open chat sockets. A signed-in chat user always speaks as their token's subject. |
| Slack | Requires a `bot_token` with `chat:write` in addition to the Socket Mode `app_token`. History uses the optional `history_token`, or the bot token. [conversations.history](https://docs.slack.dev/reference/methods/conversations.history/) · [conversations.replies](https://docs.slack.dev/reference/methods/conversations.replies/) |
| Discord | The bot needs to read and send messages and create and reply in threads. History includes the messages the bot can read. |
| Custom | Published through the channel's websocket event interface. |

## Access

Reading and writing an inbox requires the `admin` or `maintainer` organization role. Native and custom channels also apply their own `oauth2_issuer_uri`, `oauth2_audience` and `oauth2_claims` rules. The provider connection acts as the channel's integration, so grant inbox access only to people who may see that integration's conversations.

## API

All routes are under `/orgs/:orgId/flows/:flowId/channels/:channelId/inbox`.

| Route | Description |
| --- | --- |
| `GET /?threadId=&before=&limit=` | Messages, oldest first, at most 50. `before` is a message id. |
| `POST /` | Send `{ id?, text, threadId?, replyTo? }`, or share a workflow with `{ card: { type: "workflow", flowId } }`. |
| `GET /:id` | A message. |
| `GET /threads` | Threads, most recently updated first. |
| `GET /history?threadId=&cursor=` | Import a page of Slack or Discord history: `{ messages, next }`. |
