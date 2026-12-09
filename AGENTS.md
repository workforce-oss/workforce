# Workforce

Workforce is a platform for building AI-and-human workflows ("flows"). It's a Yarn Classic monorepo of TypeScript packages.

Read the code you are changing **and its nearest established sibling** before writing anything. New code must be indistinguishable in shape and style from the code around it. When in doubt, copy the pattern in `workforce-core/src/objects/tool` or `workforce-core/src/objects/tracker`. They are the reference implementations.

## Packages

| Package | What it is | Build / test |
|---|---|---|
| `workforce-core` | Domain model, DB models, brokers, Express routers. Everything else depends on it. | `yarn workspace workforce-core build`, `npm test` / `./test.sh <path>` (mocha + chai) |
| `workforce-server` | Express host. Components mount core routers and start brokers. | `build`, `test:e2e` (Docker: postgres, redis, weaviate) |
| `workforce-api-client` | Typed REST + websocket clients (`WorkforceAPIClient`). Every TS/TSX consumer calls the API through it. | `build` |
| `workforce-ui-core` | Shared React: `Auth`, zustand stores, shared components | `build` |
| `workforce-ui` | Admin and flow designer (CRA, MUI + Tailwind, reactflow) | `build` |
| `excelsior` | End-user chat, inbox and tool-output SPA (CRA, Tailwind theme variables) | `build`, `test` (CRA jest) |
| `workforce-cli` | `commander` CLI. One action per file in `src/commands/`. | `build` |
| `workforce-sdk` | Re-exports of core and api-client for external consumers | `build` |
| `workforce-storage-api` | File storage service | `build` |
| `workforce-agent` | `commander` CLI that runs coding runs and terminals on a user's machine. esbuild bundles it so the served tarball has no private dependencies. | `build`, `test` (mocha + chai) |
| `workforce-mcp` | MCP stdio server over the Workforce API, through `workforce-api-client` | `build`, `test` (mocha + chai) |
| `workforce-vscode`, `workforce-ui-embedded-chat`, `workforce-ui-openai-webrtc` | Satellite clients | see each `package.json` |

Commands:
- Use **Yarn** (`yarn install --frozen-lockfile`). `yarn.lock` is authoritative; root `package-lock.json` is stale, so don't update it.
- Build core first; most packages consume `workforce-core/dist`: `yarn workspace workforce-core build`. `npm run build` at the root builds every package in dependency order, and `npm test` runs every package's tests.
- Server end-to-end tests need Docker (they start temporary PostgreSQL, Redis and Weaviate containers): `npm run test:e2e`.
- Type-check and lint core: `cd workforce-core && npx tsc --noEmit && npx eslint src`. Lint must stay clean. `--quiet` should print nothing.
- Run one core spec: `cd workforce-core && npx mocha --exit tests/helpers/jwt.ts tests/objects/tracker/api.spec.ts`. You can also run `./test.sh objects/tracker` (a directory) or `./test.sh objects/tracker/api.spec.ts`.
- Local demo stack: `npm run docker:local` (nginx on :8084 → `/workforce-api`, `/excelsior`, `/workforce-ui`, `/insecure` local OAuth).
- Use Node 20 (`node:20-alpine` images; core `engines >=20.17`).

## Architecture (workforce-core)

- A **flow** is a graph of objects: channels, documentation, resources, tasks, tools, trackers. Workers (AI or human) are org-level and are matched to tasks by skills. Credentials are org-global and encrypted. The API references them by name; the DB stores ids.
- Runtime data flow:
  - API write → `BaseModel.save()` writes an **Outbox** event in the same transaction.
  - `ObjectManager` picks the event up and calls `XBroker.syncObject()`.
  - `ObjectFactory` builds the impl. Brokers drop objects whose flow is inactive.
- Objects talk to each other over **rxjs Subjects** from `SubjectFactory.createSubject({ channel: "<object>.<event>", mode })`. The mode is `in-memory` or `redis` (also `google-pub-sub`, `kafka`). Subjects are the only cross-process channel: the REST API process and the engine process may be different machines.
- Brokers are singletons on `BrokerManager` (`BrokerManager.toolBroker`, …) and are created in `init()` / `reset()`.
- Caches are `MapFactory.for<T>(table, key)` (an `AsyncMap`, in-memory or redis).
- External events arrive by **webhook or websocket through `WebhookRouteManager`**. Trackers show the pattern: `addRoute` + `subscribeToWebhookEvents`, then push into the object's subject. Polling is only a documented fallback when webhooks are unavailable (`webhooksEnabled: false`). **Never** busy-wait with `setInterval`/`delay` loops over DB rows.
- Brokers and objects read environment variables only through `Configuration` (`src/config/configuration.ts`), never `process.env` directly. Add a `static get X()` getter when you need a new one.

### Object domain layout: `src/objects/<type>/`

```
model.ts             types only (browser-safe): XConfig, request/response/event interfaces,
                     subtype registry `export const xTypes = [...] as const; export type XType = typeof xTypes[number];`
                     statuses as string-literal unions (`export type ToolRequestStatus = "a" | "b";`)
base.ts              abstract class X<TConfig> extends BaseObject<TConfig>
broker.ts            XBroker extends BaseBroker; static async create({mode}) wires SubjectFactory subjects
api.ts               export const XRouter: Router = ModelRouter("x", { additionalRoutes: [...] })
api.<thing>.ts       secondary routers (CrudRouter with explicit handlers)
db.ts                XDb extends BaseModel  (flow objects)
db.<thing>.ts        secondary tables: XThingDb extends Model<XThingAttributes, XThingCreationAttributes>
cache.<thing>.ts     AsyncMap-backed caches
factory/factory.ts          XFactory.create(config, onFailure): switch on config.type → new Impl(config, onFailure)
factory/config_factory.ts   XConfigFactory.variablesSchemaFor / defaultConfigFor: each case delegates to <Impl>Metadata
impl/<name>/<name>.ts            concrete class: logger = Logger.getInstance("ClassName")
impl/<name>/<name>_metadata.ts   XMetadata.defaultConfig(orgId) + XMetadata.variablesSchema()
```

Domains that are not flow objects but are org- or user-scoped (`identity/`, `secrets/`, `prospect/`) live at `src/<domain>/` with the same `api*.ts` / `db*.ts` / `model.ts` / `broker.ts` file roles.

**Adding a subtype** (e.g. a tool):
1. Add it to `toolTypes` in `objects/tool/model.ts`.
2. Create `impl/<name>/<name>.ts` and `impl/<name>/<name>_metadata.ts`.
3. Add a case to `factory/factory.ts`.
4. Add cases to both methods of `factory/config_factory.ts`.
5. Add the UI icon in `workforce-ui/src/util/util.ts` (`CustomIcons`) and the palette entry in `workforce-ui/src/components/layout/designer/Sidebar.tsx`.

`objects/base/factory/*` picks up subtypes automatically. Only edit it when adding a new object **type**.

**Adding a DB model**:
- Write `@Table({ tableName: "snake_case_plural" })` with one decorator per line and one multi-line `@Column({...})` per field, using `declare`.
- Use the id column `@Column({ type: UUID, defaultValue: randomUUID, primaryKey: true })` with `randomUUID` from `"crypto"`.
- Declare relations with `@ForeignKey(() => ParentDb)` + `@BelongsTo(() => ParentDb, { foreignKey, onDelete: "CASCADE" })`. Don't add `hooks: true` to a `BelongsTo`: destroying the child then tries to destroy the parent. Some older tables do this. Put `hooks: true` only on the parent's `@HasMany`/`@HasOne`.
- JSON columns: declare `type: JSON` with TS type `string`. Write with `jsonStringify`, read with `jsonParse<T>` (`src/util/json.ts`).
- Always provide `toModel()` (→ the `model.ts` interface) and `loadModel(model)`. Route handlers return `toModel()` output, never raw rows.
- Register the model in **every** list that needs it:
  - `workforce-core/tests/helpers/db.ts` `newDb()`
  - `dbModels()` of each server component that touches it (`workforce-server/src/components/impl/{rest_api,engine,async_api}.ts`), one per line
  - `src/index.ts`

### API routers

- Use `ModelRouter(type, { additionalRoutes })` for flow objects. Use `CrudRouter({ create, read, list, update, delete })` with explicit handler arrays for other resources (`objects/worker/api.skill.ts`). Add extra endpoints through `additionalRoutes: [(router) => router.post("/:id/thing", [...handlers])]`.
- Each handler is an array: `bodyParser.json({ reviver })`, then `AuthorizationHelper.withOrgRole([...])` or `.withSpaceRole([...])`, then validators, then `async (req, res) => { try { ... } catch (e) { Logger.getInstance("x-api").error(`${req.originalUrl} ${(e as Error).message}`, e); res.status(500).send([{ message: "..." }]); } }`.
- Always scope queries by `req.params.orgId`, and by the owning user where the resource is personal. When the caller can't see a resource, return **404**, not 403.
- Status codes:
  - create → `201` (or `200` when it upserts an existing row)
  - read/list → `200` with `toModel()` output
  - delete → `{ id, deleted: true }`
  - validation → `400` with `[{ message }]`
- Server mounting lives in `workforce-server/src/components/impl/rest_api.ts` `httpRoutes()`: `"/orgs/:orgId/<resources>": [cors, auth, XRouter]`. Every user-facing route gets `cors` + `auth`.
- Machine-to-server routes that authenticate with a non-JWT credential (device tokens) still go through a core router and an `AuthorizationHelper`-style middleware. Don't inline the auth.
- Websockets authenticate with the established first-message `{ token }` → `{ success, message }` handshake (`WebhookRouteManager`, `RestApiComponent.watchTaskExecutions`). Server websockets belong in a component's `wsRoutes()` or in `WebhookRouteManager`, never in a free-floating module.

### Tools

- A tool implements `execute(request): Promise<ToolResponse>` and returns `{ toolId, requestId, taskExecutionId, timestamp, success, machine_message, machine_state?, human_state? }`. `human_state` (`{ name, type, directUrl | embed }`) is what UIs render.
- `schema()` returns `{ functions: FunctionDocument[] }`. One impl class means one coherent schema: don't switch schemas on `config.type` inside a shared class.
- Long-running or human-in-the-loop work returns promptly, or resolves `execute()` from a broker subject event. **Never poll the database in a loop.**
- Values people enter as secrets live in the secret manager. Workers see only `{{secret:<id>}}` references, scoped to the flow that collected them (`SecretReferenceHelper` in `objects/credential`).
  - `ToolBroker` resolves references in tool arguments and masks the values in responses.
  - `BaseBroker.syncObject` resolves them in object variables.
  - Never log tool arguments or chat message bodies after resolution, and never add a parallel encrypted store.

## Style

- **Match the file's existing indentation**: tabs in `base/api.ts`, `base/broker.ts`, `tool/broker.ts`, `tool/base.ts` and `webhook_route_manager.ts`; 4 spaces in most others; 2 spaces in `tool/factory/factory.ts`. There is no formatter, so don't reformat untouched code.
- Write readable, multi-line code:
  - one statement per line, object literals one property per line when they don't fit;
  - braces on every `if`;
  - explicit return types on public methods.
  - No dense one-liners or chained ternaries.
- Logger: use a class field `logger = Logger.getInstance("ClassName")`. Prefix messages with the method and use key=value pairs: `` this.logger.error(`handleRequest() toolId=${id} error=${err}`) ``. Thrown errors: `` new Error(`ToolBroker.execute() toolId=${id} not found`) ``.
- Promises: every fire-and-forget promise gets `.catch((err: Error) => this.logger.error(...))`. ESLint (`recommendedTypeChecked` + `stylisticTypeChecked`) enforces no floating promises and prefers `??` over `||`.
- Imports: relative ESM with a `.js` extension; `"crypto"`, not `"node:crypto"`; plain `import { X }` (use `export type` only in `index.ts`/`model.ts`). `src/model.ts` must stay browser-safe, so it holds types and const arrays only.
- Filenames are snake_case with dotted role prefixes (`db.tool_request.ts`, `api.tool_image.ts`). Class suffixes: `Db`, `Broker`, `Router`, `Factory`, `ConfigFactory`, `Metadata`, `Manager`. Object `variables` keys are snake_case.
- Comments explain *why*, briefly. Don't narrate.

## Tests

- Core:
  - mocha + chai `expect` + supertest. `tests/` mirrors `src/` (`tests/objects/tracker/{api,broker,db}.spec.ts`).
  - Use `tests/helpers/db.ts` (`newDb()`, `createOrg`, `createUser`, `createBasicFlow`, …), `tests/helpers/jwt.ts` (`createJwt`, `issuerHandlers`) and `tests/helpers/mock_objects.ts`.
  - API specs mount the router on `express()` with `auth({ issuerBaseURL: "https://localhost:3100/", audience: "https://api/" })` and must cover the cross-org 404.
  - Broker specs construct the broker with `{ mode: "in-memory" }` and register an `impl/mock` object.
- Every new core module gets specs alongside the domain it lives in.
- Server e2e: `workforce-server/tests/e2e/*.spec.ts` (mocha + chai), using `TestContext`, plus YAML fixtures in `tests/e2e/configs`.

## Frontend

- Components are arrow functions in named exports with a `Component` suffix: `export const TaskExecutionListComponent = (props: {...}) => {`. Only `App` is a default export.
- Shared state lives in zustand stores in `workforce-ui-core` (selector + `shallow`). workforce-ui has its own `src/state/store.*.ts`, whose actions call `WorkforceAPIClient`.
- All HTTP and websocket access goes through `workforce-api-client`. To add an endpoint:
  - Add or extend a `RestApi`/`OrgSubResourceAPI` class in `src/api/<name>_api.ts`, following the `getInstance` singleton pattern.
  - Register it in `src/index.ts`: `WorkforceAPITypes`, unions, and a `static get XAPI()` on `WorkforceAPIClient`.
  - Socket APIs extend `WebsocketAPI`.
  - Never use raw `fetch` or `new WebSocket` in components.
- Excelsior styles with Tailwind classes and theme variables (`bg-bg-000`, `text-text-100`), not per-feature CSS files. workforce-ui uses MUI `sx` + Tailwind.

## Git

- Commit subjects are short, lowercase and imperative ("add option to push files from directory"), with no body or type prefix.
- Commit only when asked. Branch off `main` for features.
