# Collaboration Tool

A **workforce-collaboration-tool** lets a worker in a conversation ask the person it is talking to for structured input at any point, with a form, and share its workflow. Attach it to a conversational task that has a channel.

## Schema

```yaml
tool:
  name: Collaborate
  type: workforce-collaboration-tool
  channel: My Channel
```

## Functions

| Function | Description |
| --- | --- |
| `request_form` | Sends a form into the conversation. Takes a `title` and up to 32 `fields`, each with a unique `key`, a `label`, a `type` (`text`, `number`, `select` or `secret`), an optional `required` flag and, for `select`, its `options`. |
| `read_form` | Returns the form's status and answers. A worker can only read forms requested in its own task. |
| `show_workflow` | Posts the current workflow as a card in the conversation. |

## How a form works

1. The worker calls `request_form`. In native chat (Excelsior and the embedded chat) the form appears inline in the conversation. In Slack and Discord the worker shares a link to the form in Excelsior instead. Set `EXCELSIOR_BASE_PATH` to Excelsior's absolute URL so that the link works outside Excelsior.
2. The person fills it in and submits it. In native chat the answers travel over the chat connection, so this also works in anonymous embedded chat.
3. The answers reach the worker as the person's next message:

    ```json
    {
      "formId": "…",
      "title": "Connect the billing API",
      "answers": { "account": "acme", "api_key": "{{secret:9b2e…}}" },
      "secretFields": ["api_key"]
    }
    ```

## Secret values

Fields of type `secret` are always private. The person can also mark any other answer private, and an answer that repeats a private value is treated as private too.

Private values are stored in the secret manager. The worker, the conversation and the API only ever see a **secret reference**, `{{secret:<id>}}`. A reference can be resolved only by objects in the workflow where the value was collected:

- **Tool call arguments.** When a worker passes a reference to a tool, the engine gives the tool the value and masks it again in the tool's response, so a worker can use an API key without seeing it.
- **Object variables.** A tool's, channel's or other object's variables may contain references. They are resolved when the engine loads the object, the way credentials are merged; the stored configuration keeps the references.
- **Credentials.** The [workflow management tool](workflow-management-tool.md)'s `save_credential` saves references as a named credential that any workflow in the organization can use.

## API

Excelsior's form page, used for Slack and Discord conversations, submits through:

| Route | Description |
| --- | --- |
| `GET /orgs/:orgId/forms/:id` | The form and its answers. |
| `POST /orgs/:orgId/forms/:id/submit` | Submit `{ values, privateFields }` once. |
