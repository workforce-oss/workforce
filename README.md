# Workforce

#### *Define processes, deliver value.*



## Excelsior channel inbox

Open `/excelsior/` to select a Workforce organization and channel. With local authentication, Excelsior shows its sign-in page at `/excelsior/login` and returns you to the view you opened. For local development after the root build, start the UI with `npm start -w excelsior` on port 3002. The inbox uses the existing channel-history roles (organization admin or maintainer) and checks the configured native or custom channel's identity requirements. The provider connection acts as the channel integration. A Workforce user does not need to sign in to Slack or Discord individually. Grant inbox access only to people who should see that integration’s conversations.

Use **Send** to start a conversation and **Reply in thread** to continue one. Active workflows accept sends even when the REST API and engine run in separate processes. The timeline shows queued, sent and unconfirmed delivery. A send interrupted after external dispatch can be unconfirmed. Check the provider before resending. Native and custom WebSocket delivery indicates publication to the channel transport. Offline clients can read the Workforce timeline. The composer sends text. Attachment-only messages can display filenames or image placeholders. Provider edits, deletions and file contents are outside the current sync.

| Channel | Connection and history |
| --- | --- |
| Native | The inbox captures incoming chat and displays existing stored channel messages. **Native workspace** opens the original chat, task and tool panels. |
| Slack | Configure the Socket Mode app token, channel ID and a bot token with permission to post to that channel. **Load provider history** and **Load thread history** use the read scopes supported by the installation. An optional `history_token` supplies a separate read identity. [Slack history](https://docs.slack.dev/reference/methods/conversations.history/) · [Thread replies](https://docs.slack.dev/reference/methods/conversations.replies/) |
| Discord | Configure a guild text channel and its bot token. The bot needs access to read messages, send messages, create threads and reply in threads. Provider history pages include earlier messages accessible to the bot. [Discord message API](https://docs.discord.com/developers/resources/message) |
| Custom and mock | Custom channels publish through their existing WebSocket event interface. New conversations are published channel-wide and replies target the selected thread. Mock channels run locally for development. |

**Build a workflow** opens the shared builder in Excelsior. Download the workflow as YAML or use **Save draft** to create an inactive workflow in the selected organization. **Share a workflow** adds its task and channel connections to a conversation. Workflow cards show a snapshot from the moment of sharing. Existing designer URLs continue to work.

### Run Claude Code or Codex on a registered machine

Open **Coding sessions → Register machine** in Excelsior. Name the machine and follow the install and pairing commands. The Workforce server serves the installable npm package. On the coding machine, install Node.js 20.17 or later and sign in to `claude` or `codex`. Register from the project directory and keep `workforce-agent start` running. You can select the machine and provider, approve native CLI prompts, and reattach to a running terminal from Excelsior. [Agent installation and session management](workforce-agent/README.md)

For automatic work, attach the **Workforce Agent** tool (`workforce-agent-tool`) to a task in an authenticated native channel. Start the registered agent with `--auto-flow <workflow-uuid> --provider codex` or `--provider claude`. The coordinator calls `run_coding_task` with the brief, waits for the machine's result, and uses `complete_task` to post it in chat. Open the coding task under **Tasks** to see its status, brief, and result.

For a manual handoff, the same tool provides `request_coding_task`. Open its card to select a machine, start a session, or share a result. Workers can retrieve that result with `read_coding_task`. Direct coding sessions also work without a flow or channel. Machine access is private to the registering user. Coding sessions support organization developers, maintainers and admins. Workflow cards use the channel inbox's existing access rules.

### Request data entry during a workflow

Add a tool of type `workforce-collaboration-tool` to the workflow and select it on a conversational task with a channel. It provides `show_workflow`, `request_form` and `read_form`. A form takes a title and fields with a unique key, label, type, optional required flag, and options for a select field. Supported types are `text`, `number`, `select` and `secret`. A worker can ask the human to complete the card, then use the public answers in the conversation.

The browser submits field values directly to the authenticated form endpoint. Fields declared secret are always private. A human can also mark an ordinary answer private. Public answers and a receipt naming the private fields are available to chat and MCP. A task-created form also sends that receipt to its task session. Private values are encrypted with a per-submission AES-GCM key wrapped with the Workforce API public key. Only trusted backend code with the corresponding private key can consume them using `readPrivateFormValues(orgId, formId)`. Persist the API encryption key across restarts. Use HTTPS for remote deployments.

### Connect an MCP client

From the repository root, run `yarn install --frozen-lockfile` and `npm run build -w workforce-core`, then configure a local stdio MCP server in your client. Use the absolute path to this checkout and supply a Workforce access token for the organization. `WORKFORCE_TOKEN_FILE` names a private file containing the token alone. The server rereads it on each call, so a renewed token takes effect immediately. `WORKFORCE_ACCESS_TOKEN` is also supported.

```json
{
  "mcpServers": {
    "workforce": {
      "command": "node",
      "args": ["/absolute/path/to/workforce/workforce-mcp/server.mjs"],
      "env": {
        "WORKFORCE_API_URL": "http://localhost:8084/workforce-api",
        "WORKFORCE_ORG_ID": "<organization UUID>",
        "WORKFORCE_TOKEN_FILE": "/absolute/path/to/private/workforce-token"
      }
    }
  }
}
```

The tools list channels and workflows, create inactive workflow drafts from ordered steps, inspect workflow connections, read timelines and provider history, send messages, share a workflow, open a form and read a card. Form requests return an Excelsior link where the human enters values outside the MCP client. Set `WORKFORCE_EXCELSIOR_URL` if Excelsior runs on a different origin from the API. Use `REACT_APP_WORKFORCE_API_URL` and `REACT_APP_WORKFORCE_AUTH_URL` at UI build time for a separate API or issuer. [MCP guidance for sensitive input](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)

## Build and run a workflow

From the repository root, install the workspaces with Yarn Classic and build them in dependency order. The build and test suites have been verified with Node 22 LTS. The provider CLI you install must also support your Node version.

```sh
yarn install --frozen-lockfile
npm run build
npm run dev -w workforce-ui
```

Open `/workforce-ui/build` on the UI development server. Enter a goal and the instructions for each step, arrange the steps, and download the YAML. The builder works without signing in. In the signed-in designer, **Build workflow** opens the same form and places the result directly on the canvas. Drafts start inactive and include a native chat channel, a coordinator, and one task per step. Review the draft before activating it.

### Use your AI subscription

Install the current provider CLI on the computer that runs the workflow. Sign in interactively as the same OS user that will run Workforce. Account selection, quota, and any optional overage billing are managed by the provider.

| Provider option | Personal sign-in |
| --- | --- |
| `openai` | Run `codex login`, choose **Sign in with ChatGPT**, and confirm with `codex login status`. [Codex authentication](https://developers.openai.com/codex/auth/) |
| `anthropic` | Run `claude auth login`, choose your Claude subscription, and check `claude auth status`. Signed-in headless Claude Code draws from the plan's limits. [Claude plan usage](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) |
| `google` | Install Antigravity CLI (`agy`), launch it, and select the personal Google account with your plan. Run `agy usage` to check your account quota. A Cloud project selected for pay-as-you-go has its own billing. [Installation](https://antigravity.google/docs/getting-started/) · [Account selection](https://antigravity.google/docs/install/) |

Design a workflow from a goal, or start with a file downloaded from the builder. You can design with one provider and run with another.

```sh
./cli.sh workflow design 'Turn meeting notes into decisions and action items' \
  --provider openai --output meeting.yaml
./cli.sh workflow run meeting.yaml --provider openai \
  --input 'We approved the June launch. Sam will send the announcement on Friday.'
```

The local runner executes text steps in the listed order and passes the original request and the preceding result to each step. The final result goes to standard output. For nested workflows, connected resources, tools, or trackers, import the file into the designer and run it on the engine.

### Use a subscription in the engine

#### Run a personal development instance with ChatGPT

From the repository root, install the workspaces and run the following commands. The personal server runs on this computer so it can use the signed-in Codex CLI. It serves both the Workforce engine and Excelsior on loopback port 8085.

```sh
npm run build -w workforce-core
npm run build -w workforce-server
PUBLIC_URL=/excelsior npm run build -w excelsior
npm install --global --prefix "$HOME/.workforce/personal/agent" @openai/codex ./workforce-server/dist/workforce-agent.tgz
export PATH="$HOME/.workforce/personal/agent/bin:$PATH"
codex login status
npm run start:personal -w workforce-server
```

If Codex asks for authentication, run `codex login` and choose **Sign in with ChatGPT**. Open [personal Excelsior](http://127.0.0.1:8085/excelsior/) and sign in as `developer` with the generated password in `~/.workforce/personal/login-password`. The workspace opens in **Workflow Management**. Use chat to list and inspect workflows, create an inactive draft from a goal and steps, or activate and deactivate a workflow. Asking chat to inspect a workflow opens its graph in the Excelsior tool panel. Choose **Stored spec** to see its saved JSON. Use the arrow on the right edge to open the panel and browse workflows. Expand a channel in the sidebar to reopen its threads, task trees, and coding results. Use **Workforce Development** for coding requests. Both built-in workflows use the `subscription-openai` worker. Its SQLite database, keys and sign-in persist in `~/.workforce/personal`.

To connect a coding checkout, create a pairing code under **Coding sessions → Register machine**. In another terminal run the following, replacing the checkout path with the directory where Codex should work.

```sh
export PATH="$HOME/.workforce/personal/agent/bin:$PATH"
workforce-agent register --server http://127.0.0.1:8085/workforce-api --workspace /path/to/checkout --config "$HOME/.workforce/personal/agent.json"
workforce-agent start --config "$HOME/.workforce/personal/agent.json" --auto-flow "$(cat "$HOME/.workforce/personal/development-flow-id")" --provider codex --build-profile workforce-development
```

Use the checkout you edit in the IDE and start from a clean `v2` branch. The local build profile runs the root `npm run build`, commits the verified changes and publishes Excelsior. Start the engine with `npm run start:personal -w workforce-server` to enable reloads after backend tasks have reported their result.

Keep the server and agent running. Ask for a repository change in the **Workforce Development** workspace. The coordinator dispatches the request to Codex. Follow its status under **Tasks** and read the result in the workspace.

#### Configure an existing engine

Use a private, single-user Workforce installation for this mode. Configure an AI worker with model `subscription-google`, `subscription-openai`, or `subscription-anthropic`. Set the worker’s concurrent task limit to at least two for a coordinator with sequential child tasks. Save the worker, then set both environment variables on the engine and restart it.

```sh
export WORKFORCE_PERSONAL_WORKER_ID='<saved worker UUID>'
export WORKFORCE_PERSONAL_USER_ID='<your Workforce user UUID>'
```

The engine process needs the signed-in provider CLI on its own PATH and access to its login session. A container has its own filesystem and user environment. Keep the organization and message broker private. Start each workflow in authenticated native chat. The engine verifies the owner, the selected worker, the organization membership and the task participants. The subscription workers support text replies and task-defined function calls. Vision and realtime audio use the existing API workers. Use API-key workers for shared deployments.

### Verify the installation

```sh
npm test
npm run test:e2e
```

The root suite covers core, CLI, SDK, API client, storage, Realtime, workflow state and all three web apps. The server integration suite starts temporary PostgreSQL, Redis and Weaviate containers with dummy credentials and requires Docker. For the full suite, also install the Yarn workspaces in `workforce-vscode/` and provide Go, make, Docker, kind and kubectl. From the root, `npm run test:all` adds the VS Code extension, editor services, and Kubernetes operator tests. The operator suite creates its own cluster.

## Join the Community

![Discord](https://discord.com/api/guilds/1295137238933442622/widget.png?style=banner2)

## Overview

(Skip to the [Local Demo](#local-demo) section to get started quickly)

Workforce is an api-driven, multi-tenant, distributed runtime and development tool for LLM-powered automation and experiences. It is designed around a simple declarative specification that allows users to define the work they want done, and the platform manages all of the technical integration and scaling. It can be thought of as an automated task-scheduler on steroids.

The primary design goal is to create a scalable, reliable, and secure platform for automating business processes.

The universality of internal representations allows for straightforward generation of fine-tuning datasets that can be used for training tailored models for specific tasks. This essentially allows an expensive worker to train a lower-cost replacement.

#### *Mange work, not workers.*

Workforce is a **value-centric** platform that focuses on defining the *work* that needs to be done, as opposed to an **agent-centric** platform that focuses on defining *workers*.

The fundamental theory of Workforce is that there is a many-to-many relationship between the skills of workers, and the skills required by work. To optimize for this, rather than thinking of workers as *having roles*, and work being *assigned by roles*, we think of work as *requiring skills*, and workers as *having skills*. A general pool of workers can then be matched to any tasks that match their skillset, rather than creating a complex system of roles and assignments.

The system focuses on optimizing utilization at the minimum possible cost. Task assignment is balanced based on the availability of skills within the pool, the rarity of skills amongst workers, and the current workload of the workers.

#### *Strike a balance between autonomy and control.*

Workforce focuses on working within the confines of the realities of LLMs, while also leveraging their capabilities to fullest.
- They are capable of handling diverse, unstructured inputs
- They are good at translating between different systems
- They can fail in unpredictable ways

Workforce focuses on **high-value** tasks. These are the kinds of tasks that generally require concerted knowledge work, and are difficult to automate with traditional methods due to the complexity and variety of the inputs and outputs.

#### *The more precisely a task is defined, the more likely it is to be successful.*

The key elements of a **task** are:

- **Inputs**: This can be thought of as a bill of materials for the task. It defines the resources that are required to complete the task.
- **Outputs**: The products of the task. The completion of a task is defined by the generation of these outputs, and the purpose of a task should be thought of in terms of the outputs it produces.
- **Documentation**: Supplementary information that may be needed to complete a task.
- **Tools**: These are the **sufficient** set of tools required to complete the task. A task should have no more and no less than the tools required to complete the task.
- **Required Skills**:  A worker must have all of the required skills to be considered for a task.
- **Instructions**: These are the **barely sufficient** set of instructions that inform a worker of the the nature of the task. There should be a clear definition of done and clear acceptance criteria for the task.

A Task Definition should be considered a **complete** definition of the task. The worker should not need to know anything beyond the scope of the task definition, and it should need nothing more than the tools and materials provided in the task definition.

Workforce supports tasks that may typically be considered "agentic" in nature, such as chatbots, coding assistants, and other interactive systems, but the agentic behavior should be considered **synthetic**, as the task definition is what drives the behavior, not the worker.

The most important part of using Workforce comes down to **process definition**. By analyzing business processes and deconstructing them into a set of discrete tasks, you can focus on reducing the error rate of tasks in isolation, allowing for robust, scalable, and reliable automation.

### Example Use Cases
- Customer Support Automation
- Embedded Chatbots w/ Tool Integration
- Headless Coding Automation
- Bug Reporting Directly From Chat
- Interactive Coding Assistants
- Interactive Documentation
- Ticket Management
- Code Review Automation
- Conversational Interfaces
- Data Classification and Aggregation
- SDLC Automation
- Anything Else You Can Imagine

A detailed sequence diagram of the flow of a demonstrative task through the system can be found [here](./docs/TASK_DIAGRAM.md).

Workforce is designed to be implementation-agnostic and can support arbitrary integrations that satisfy the API contract. If you already have well-defined processes, you can use Workforce to automate them without having to change your existing systems.

Workforce supports triggering procedures from arbitrary interfaces, and it can support complex workflows that span across multiple external systems.

The built-ins provide a starting point for common use cases, but the system is designed to be extensible and allow the broader community to build and share their own integrations.

Flows can span multiple tasks and systems. A relatively simple flow can create large dynamic behavior.

## Disclaimer

A lot of time was borrowed from the future early on in this project. There is tech debt. The interface definitions are fairly defined, but individual implementations may be a bit rough around the edges.

One of the key long term design goals is for implmentations to be maintained entirely separately from the core runtime so that they can be worked on independently by the community.

The core runtime is planned to be re-written in Go. The current implementation is a prototype intended to explore the design space through rapid iteration.

# Additional Components

## Excelsior

This repository also contains a chat interface called Excelsior that allows you to interact with flows in a conversational manner. It demonstrates how to make use of the rich tooling provided by the channel interface to build interactive, collaborative applications with complex, dynamic structures.

For collaborative tool sessions, it currently supports a browser-hosted python interpreter, an iframe host for arbitrary web content, which can be used for Google Slides, or other web-based interfaces that have a backing API, and an Excalidraw whiteboard.


## VS Code Extension

The Coding Tool connects to a VS Code extension that gives the system deep integration with the IDE. In local mode, tasks that use the coding tool will connect to VS Code locally on the end-user's machine. In remote mode, a Kubernetes pod will be spun up with a remote VS Code server, and the end user can connect to a dynamically-generated URL through their browser.

Repositories used with the Coding Tool require a custom index.json file that defines the structure of the repository. This file is used to provide context to the Coding Tool and to allow it to navigate the repository and follow patterns. Presently, this file must be created manually, but it is well within the capabilities of the system itself to build a flow that can generate this file, it just may be cost-prohibitive to achieve the level of fidelity required to make the coding tool maximally useful.

The Coding Tool can function on projects of arbitrary size and will happily make changes that span many files and directories. It is designed to be able to operate entirely autonomously, but can also be used in a more interactive mode where the user is prompted for input.

## CLI

The CLI wraps the API and provides a convenient way to interact with the system. It can be used to push objects to the server, pull objects from the server, and interact with the chat interface.

The system was designed so that you can manage your own flows in version control, and CI sytems can use the CLI to push changes to the server.

You can even create a flows in Workforce to help manage and collaborate on the development of your flows!

## Workforce UI

The Workforce UI is a web-based interface that allows you to interact with the workforce server. It allows you to create and manage objects, view logs, and includes a rich GUI for building flows.

![Workforce UI](./docs/images/workforce-ui.png)

## Embedded Chat

The Embedded Chat is a web-based chat interface that allows you to inject a chat interface into any web page. It can be included in any web page by adding a script tag and the appropriate configuration.

# Fundamentals

The Workforce API is composed of the following primitives:

- **Flow**: A flow is the top-level unit defining a process and serves to logically group objects together. It is the highest level of abstraction in the system and is used to define the overall process that you want to automate. 

- **Task**: A task is a unit of work that is executed by a worker. It is the smallest unit of work in the system and is used to define the individual steps that make up a flow. Tasks have defined inputs, and outputs, and can have sub-tasks, which allows you to build complex, dynamic workflows.

    Tasks should be thought of in the following way:

- **Channel**: A channel is a communication mechanism that allows interaction with the system. It is used to both trigger tasks and to provide conversational interfaces.

- **Resource**: A resource is a reference to versioned data that is used by tasks. It is used to provide input to tasks and to store output from tasks. It can serve as both a trigger and a supplement to tasks. As an input, this can be thought of as a simple form of retrieval-augmented-generation. As an output, this should be thought of as a form of artifact management.

- **Tool**: A tool is a reference to an external system that is used by tasks. Workers will automatically determine the best tools to use based on the task definition. There are several built-in tools, but any API with an OpenAPI specification can be used as a tool.

- **Tracker**: A tracker is a reference to a tracking system that is used by tasks. It is used to provide visibility into the status of tasks and flows. Trackers are considered first-class citizens of the system to facilitate fully automated flows managed entirely by trackers like Jira, GitHub, or Trello.

- **Document Repository**: A document repository is a reference to a system that stores documents that can be used by tasks. It is used to provide context to tasks and to store output from tasks. The internal runtime will manage the vectorization of documents to support retrieval-augmented-generation. The current implementation relies on Weaviate and the OpenAI API, but the interface is designed to be pluggable.

- **Worker**: A worker is a process that executes tasks. It uses the task specification, including tools, resources, documentation, trackers, and channels to perform the work. It is responsible for managing the lifecycle of the task and reporting the results back to the system. Workers connect to external systems to perform inference based on the current task context. Workers are devoid of any business logic and are designed to be stateless and ephemeral.

    While typically this will be an LLM, an experimental UI exists that allows for a Human to act as a worker. Because Human and Machine Workers share the same internal representation, Human workers can test flows, take over for Machine Workers, or generate training data for Machine Workers.

- **Skill**: Skills associate workers with tasks. A task has a set of required skills, and a worker has a set of provided skills. The system will automatically match workers to tasks based on the required skills.

## What makes Workforce tools different?

Workforce makes use of tools to perform dynamic interactions during tasks.

Tools in Workforce allow for multiple readers and multiple writers by maintaining a versioned state. This means an end-user can update an external resource (like a Google Slides presentation, or a file during a coding session), and the system will be made aware of the changes when the next interaction occurs.

These are represented as "Machine State" and "Human State" in the system. The Machine State is the representation of the state as seen by the LLM, and the Human State is the representation of the state as seen by the end-user.

Tools have the capability of producing side-effects, and in the context of a task, this fact should be considered with care. Outputs from tasks can contain references to tools, such that the side-effects can be accounted for upon completion. For example, the coding tool may commit and push changes to a repository, and the output of the task may receive from the tool a reference to the commit to create a pull request.


# Example SDLC Flow Composition

The following is an illustrative example of the relationship between a flow and the behaviors that result from the flow definition.

## Tasks

- Task: ChatBot
    - Tool: Bug Report
    - Tool: Feature Request
    - Input: Native Channel
    - Trigger: Native Channel

- Task: Bug Report
    - Tracker: Bug Tracker
    - Channel: Production Support
    - Tool: Collaborative Coding
        - Channel: Native Channel
        - Repository: Git
    - Output: Pull Request

- Task: Feature Request
    - Tracker: Product Review
    - Channel: Product Review
    - Output: Architecture Ticket

- Task: Architecture Review
    - Tracker: Architecture Review
    - Channel: Architecture Review
    - Tool: Collaborative Architecture
        - Channel: Native Channel
        - Repository: Git
    - Output: Design Ticket

- Task: Software Design
    - Tracker: Software Design
    - Tool: Collaborative Coding
        - Channel: Native Channel
        - Repository: Git
    - Output: Development Ticket

- Task: Coding Session
    - Tracker: Development Ticket
    - Tool: Collaborative Coding
        - Channel: Native Channel
        - Repository: Git
    - Tool: Direct Message
        - Channel: Slack
    - Input: Pull Request
    - Output: Pull Request

- Task: Code Review
    - Tracker: Development Ticket
    - Tool: Automated Coding
        - Repository: Git
    - Input: Pull Request
    - Output: Pull Request

## Resulting Behavior

```mermaid
graph TD
    %% ChatBot
    subgraph ChatBot
    AC[Application Chatbot] --> UR(User Reports Issue)
    UR --> IT{Issue Type}
    IT -->|Bug Report| BT[Create Bug Report in Tracker]
    IT --> |Feature Request| FR[Create Feature Request in Tracker]
    FR --> RU(Respond To User)
    BT --> RU
    RU --> |Send Issue Link and Explanation to User| AC
    RU --> MT(Move Ticket to In Progress)
    MT --> TT{Ticket Type}
    end

    %% Bug Ticket
    subgraph Bug Ticket
    TT --> |Bug Report| PS(Send Slack Message in Production Support Channel)
    PS --> PDR(Developer States Willingness to Fix)
    end

    %% Feature Request
    subgraph Product Review
    TT --> |Feature Request| PRT(Create Product Review Ticket)
    PRT --> PMT(Move Ticket to In Progress)
    PMT --> PRC(Send Message to Product Review Channel)
    PRC --> PDSC(Product Team Discusses along with Chatbot in Multi-User Chat)
    PDSC --> PDC{Product Decision}
    PDC --> |Feature Rejected| CPT(Close Product Ticket)
    CPT --> CFT(Close Feature Request Ticket)
    end

     %% Architecture Ticket
    subgraph Architecture Review
    PDC ----> |Feature Approved| AAT(Create Architecture Ticket with Details)
    AAT --> AMT(Move Ticket to In Progress)
    AMT --> ARC(Send Message to Architecture Review Channel)
    ARC --> ADSC(Architecture Team Discusses along with Chatbot in Multi-User Chat)
    ADSC --> DSN{Design Session Needed}
    DSN --> |Yes| CAL(Collaborative Architecture Link Sent)
    CAL --> CAIDE(Link Launches IDE)
    CAIDE --> CAR(Architecture Repository Automatically Cloned)
    CAR --> CACB(IDE Architecture Chatbot Resumes Conversation)
    CACB --> CACBL(Architecture Team Chats)
    CACBL --> CCDC(Chatbot updates Diagrams Live)
    CACBL--> ATS(Architecture Team Satisfied)
    ATS --> CACBCP(Architecture Chatbot Commits and Pushes)
    CACBCP --> CLAT(Move Architecture Ticket to Done)
        DSN --> |No| CLAT(Move Ticket to Done)
    end

    %% Software Design Ticket
    subgraph Software Design
    CLAT ---> SDT(Create Software Design Ticket with Details)
    SDT --> SDMT(Move Ticket to In Progress)
    SDMT --> SDRC(Send Message to Software Design Review Channel)
    SDRC --> SDSC(Software Design Team Discusses along with Chatbot in Multi-User Chat)
    SDSC --> SDTU(Software Design Ticket Updated)
    SDTU --> SDTC(Move Software Design Ticket to Done)
    end

    %% Development Ticket
    subgraph Development Ticket
    SDTC ---> SDVT(Create Development Ticket with Details)
    end



    %% Coding Session
    subgraph Coding Loop
    SDVT --> TA(Ticket Assigned to Developer)
    PDR --> TA
    TA --> CCL(Collaborative Coding Link Sent)
    CCL --> IDE(Link Launches IDE)
    IDE --> CLN(Repository Automatically Cloned)
    CLN --> CCB(IDE Coding Chatbot Resumes Conversation)
    CCB --> CCBS(IDE Coding Chatbot Suggests Code)
    CCBS --> DD{Developer Decision}
    DD --> |Changes are Good| DA(Developer States Changes are Good)
    DD --> |Changes are Bad| DDCD{Manual Intervention Required}
    DDCD --> |Manual Intervention| DMC(Developer Manually Writes Code)
    DMC --> DA
    DDCD --> |Bot Can Probably Help| DPF(Developer Provides Feedback)
    DPF --> CCB
    DA --> CCBCP(Coding Chatbot Commits Pushes and To Branch)
    end

    %% Pull Request
    subgraph Pull Request
    CCBCP --> PRE{Pull Request Exists}
    PRE --> |No| PR(Coding Chatbot Creates Pull Request)
    PRE --> |Yes| CCBPR(Coding Chatbot Comments on Existing Pull Request)
    PR --> NDR(Reviewer Automatically Notified)
    CCBPR --> NDR
    NDR --> RC{Reviewer Evaluation}
    RC --> |Changes are Bad| RDCD{Manual Coding Desired}
    RDCD --> |Manual Coding| RMC(Reviewer Manually Writes Code)
    RDCD --> |Bot Can Probably Help| RPF(Reviewer Provides Feedback)
    RPF --> BNH{Bot Needs Help}
    BNH --> |Bot Can Indepenently Fix| ACF(Automated Code Fix)
    BNH --> |Yes| CCL
    end

    subgraph Finish
    RC ----> |Changes are Good| MPR(Merge Pull Request)
    RMC ----> MPR
    ACF --> NDR
    MPR --> MTD(Ticket Automatically Marked Done)
    end

```

## Local Demo

### Limitations

In the default configuration, the local demo does not support webhooks.

In order to make use of webhooks, please refer to the [Kubernetes Deployment Guide](./_deploy/kubernetes/terraform/README.md) for instructions on deploying Workforce to Kubernetes.
### Prerequisites

- Docker
- Node.js (v18+)

#### 1. Clone this repository
```bash
git clone https://github.com/workforce-oss/workforce.git
```
#### 2. Change to the workforce directory
```bash
cd workforce
```

#### 3. Start the local demo
```bash
npm run docker:local
```

## Loading examples

You can use the CLI to load examples into the local server. The examples are located in the `examples` directory.

#### 1. Log in to the local server

The default username for the local demo is `admin` and the default password is `admin`.

This can be reconfigured in the `_deploy/docker/local/workforce-server.env` file.

```bash
./cli.sh login
```

#### 2. Add a Worker

Add your api key to `examples/anthropic.yaml` or `examples/openai.yaml`.

Push the worker to the local server
```bash
./cli.sh push examples/workers/anthropic.yaml
```
or
```bash
./cli.sh push examples/workers/openai.yaml
```

#### 3. Load an example flow
```bash
./cli.sh push examples/excelsior/hello-world.yaml
```

#### 4. Get a url to access the Excelsior UI for the flow
```bash
./cli.sh exl
```

#### Additional Details

If you want to use examples with documents that reference document repositories, you will need to also push a document repository from `examples/document-repositories`.

The example git document repository will automatically pull in and index files that match a regular expression from the repository, making them available as documentation in flows.

## Installing the VS Code Extension

The VS Code extension is not yet published to the marketplace, so you will need to install it manually.

With the local demo running, you can install the extension by following these steps:

#### 1. Download the vsix file from the following link:
[http://localhost:8084/vscode-server/extension.vsix](http://localhost:8084/vscode-server/extension.vsix)

#### 2. Open the Extensions view by clicking on the square icon in the sidebar or pressing `Ctrl+Shift+X` (Cmd+Shift+X on macOS).

#### 3. Click on the `...` in the top right corner of the Extensions view and select `Install from VSIX...`.

#### 4. Select the downloaded vsix file.

#### 5. Reload VS Code.

## Workforce UI

The workforce UI is a web-based interface that allows you to interact with the workforce server. It allows you to create and manage objects, view logs, and includes a rich GUI for building flows.

The UI is available at `http://localhost:8084/workforce-ui` by default.

### Overview

* **Dashboard**: The dashboard shows an overflow of the system including flows, task statistics, and worker statistics.

* **Integrations**: Manage credentials used to authenticate with external systems. These are shared across all flows.

* **Skills**: Manage the skills that associate workers with tasks. These are shared across all flows.

* **Workers**: Manage the workers that execute tasks. These are shared across all flows.

* **Documents**: Manage documents than can be used for Retrieval-Augmented-Generation and included in flows.

* **Designer**: The designer is a visual interface for building flows. It allows you to drag and drop objects onto a canvas and connect them together to define the process you want to automate.

* **Observability**: View logs of task executions. You can delete started task-executions from this interface if they are stuck or can no longer be completed. Started task-executions count agains the wipLimit of the worker, so it is important to clean up any that are no longer needed to prevent the worker from being blocked. Completed task-executions do not count against the wipLimit.

## Additional Deployment Options

### Kubernetes

See the [Kubernetes Deployment Guide](./_deploy/kubernetes/terraform/README.md) for instructions on deploying Workforce to Kubernetes.
