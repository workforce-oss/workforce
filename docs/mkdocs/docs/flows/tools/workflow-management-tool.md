# Workflow Management Tool

A **workflow-management-tool** lets the organization's admins and maintainers manage workflows from a chat conversation. It acts with the permissions of the conversation's user, so it only works in an authenticated native channel, in a conversation with a single user who holds the `admin` or `maintainer` role.

## Schema

```yaml
tool:
  name: Workflow controls
  type: workflow-management-tool
  channel: Workflow Management
```

## Functions

| Function | Description |
| --- | --- |
| `read_management_thread` | The conversation's recent requests and replies. |
| `list_workflows` | The organization's workflows and whether each is active. |
| `inspect_workflow` | A workflow's channels, tasks, tools and connections. |
| `create_workflow_draft` | Creates an inactive workflow from a `name`, a `description` and ordered `steps` (`name`, `instruction`): an authenticated chat channel, a coordinator and one task per step. |
| `set_workflow_status` | Activates or deactivates a workflow. The workflow that runs this tool stays active. |
| `save_credential` | Saves a named credential from a `name`, the `type` of object it is for and its `variables`. Variables may be [secret references](collaboration-tool.md#secret-values) collected in this conversation; they are resolved when the credential is saved and never shown to the worker. Saving with an existing name replaces that credential's variables. |

Each result links to the workflow in Excelsior's workflow panel.
