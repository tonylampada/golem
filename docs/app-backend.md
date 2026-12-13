# App backend

Golem serves an app's records, files and operations from the same local server as the browser shell.
Records are plain JSON values; the store adds `id`, `version`, `createdAt` and `updatedAt`.
Business rules stay in the app; this package supplies storage, the operation boundary and the browser binding.

## Where code lives

| Path | Runs in | Imports |
| --- | --- | --- |
| `src/app.tsx` and other UI files | browser | `golem-ui`, `golem-kit/client`, `src/shared/` |
| `src/shared/` | both | plain types and values only |
| `src/server/index.ts` | server | `golem-kit/server`, `src/shared/`, `src/server/**` |
| `src/server/persistence/` | server | the only place for backend-specific code (`records.native`) |

App styling is the app's own: golem-ui ships a packaged stylesheet holding only the classes its components use, so anything beyond those is CSS written in `src/` and imported from UI code.

UI code reaches data only through `golem-kit/client`. Secrets come from `process.env` (loaded from `.env.local`) inside `src/server/`; `golem.config.ts` is bundled into the browser, so it holds no secrets.

## Configuration

`golem.config.ts` keeps `title`, `host` and `port` and adds one optional field:

```ts
export default { title: 'Field Notes', storage: 'sqlite' } // 'jsonl' (default) or 'sqlite'
```

Data lives under `.golem/data/`: `records/<collection>.jsonl` or `records.sqlite`, plus `files/<id>`. Switching `storage` starts from an empty store; there is no migration between the two.

- **jsonl**: one append-only log per collection, fsynced per write and compacted on load. A torn final line from a crash is dropped. One server process per app.
- **sqlite**: one `records` table of JSON documents through the built-in `node:sqlite`, queried with `json_extract`. `records.native` is the open `DatabaseSync` for real SQL in `src/server/persistence/`.

## Home-screen icon

An app added to an iPhone home screen shows its own picture and name and opens standalone. Drop one square PNG (1024×1024 recommended) in the app directory — `icon.png` to commit it, `.golem/icon.png` to keep it out of git — or point `icon` at another path:

```ts
export default { title: 'Field Notes', icon: 'art/notes-1024.png' }
```

The dev server then serves `/icon.png` and `/manifest.webmanifest` and writes the icon, manifest and Apple meta tags into the page head; the app's `title` becomes the home-screen name. With no PNG found the page is what it always was, titled with the app's `title`.

## Browser binding: `golem-kit/client`

```ts
import { files, invoke, records } from 'golem-kit/client'
<RecordList config={...} adapters={{ records }} />
<Upload config={{ folder: 'attachments' }} adapters={{ files }} />
const result = await invoke<{ message: string }>('notes.archive', { id })
```

`records` and `files` implement the golem-ui `RecordsAdapter` and `FilesAdapter`. A stale `update` (one with `expectedVersion`) rejects with golem-ui's `VersionConflictError`, which carries the current row. The released golem-ui 0.1.1 `RecordForm` sends only the changed fields and no `expectedVersion`, so the last save wins; call `records.update` with `expectedVersion` yourself where that matters. The next golem-ui `RecordForm` sends the loaded record's `version` as `expectedVersion` and lets the person choose between their values and the saved ones; until it is released, use it through `GOLEM_UI_SOURCE` (see `source-development.md`). `subscribe` listens to the server's change stream, so writes from any caller, the agent included, refresh open lists. Each event passes `authorize` as `changes.watch` first (see [What each role sees](#what-each-role-sees)).

## Server module: `src/server/index.ts`

Optional. When the file exists it must default-export an `AppServerModule`:

```ts
import { defineOperation, z, type AppServerModule } from 'golem-kit/server'

export const archive = defineOperation({
  name: 'notes.archive',
  description: 'Archive one note so it leaves the active list.',
  input: z.object({ id: z.string() }),
  output: z.object({ id: z.string(), version: z.number() }),
  record: (input) => ({ collection: 'notes', id: input.id }),
  async run(input, { records }) {
    const note = await records.update('notes', input.id, { archived: true })
    return { id: note.id, version: note.version }
  },
})

export default {
  operations: [archive],
  authorize: ({ operation, record }) => !(record?.locked === true && operation !== 'records.get'),
} satisfies AppServerModule
```

Exact signatures (source: `src/operations.ts`, `src/backend/app.ts`):

```ts
type AppServerModule = {
  operations?: Operation[]
  jobs?: JobDefinition[]   // see Jobs
  views?: ViewDefinition[] // see UI actions
  authorize?: (request: AuthorizeRequest) => boolean | Promise<boolean>
  resolvePrincipal?: (request: IncomingMessage) => Principal | Promise<Principal>
}
type AuthorizeRequest = { operation: string; input: unknown; principal: Principal; via: 'http' | 'agent' | 'server'; record: Row | null }
type Principal = { kind: 'anonymous' } | { kind: 'user'; id: string; name: string; roles: string[]; groups: string[]; session?: string } | { kind: 'system'; id: 'system'; name: 'System' }
type OperationContext = { principal; via; records: RecordStore; files: FileStore; model: Model; permits(record: Row): Promise<boolean>; job?: JobContext }
type Model = { extract<S extends z.ZodType>(request: { schema: S; text: string; instructions?: string; images?: string[] }): Promise<z.output<S>> }
```

- **One invoke path.** HTTP (`POST /api/app/operations/<name>`), the raw file routes and in-process agent tools (`app.agentTools(principal)`) all call the same `invoke`: validate input, load the `record` the operation names, `authorize`, run, validate output.
- **Principal** comes from the server, never from request input: local accounts when `accounts` is configured (see below), else `resolvePrincipal`. Without either, every caller is `anonymous` and `authorize` defaults to allowing everything: the local single-person mode existing apps run in.
- **authorize** runs once per call with the target `record` (or `null`), and again per row for `records.list` and `files.list`, where `false` hides the row. App operations that return lists filter with `context.permits(row)`; `context.records` and `context.files` are unfiltered.
- **Builtin operations** back the adapters and go through the same hook: `records.list|get|create|update|remove`, `files.list|upload|read|caption|remove`. File metadata lives in the internal `_files` collection, so `authorize` sees it as `record` for file reads and writes.

## Calling a model

`context.model.extract` turns free text into a value one of the app's own schemas accepts:

```ts
const meeting = await model.extract({ schema: z.object({ date: z.string(), attendees: z.array(z.string()) }), text, instructions: 'Leave a field empty rather than guessing.' })
```

The app names the shape it wants and never which model answered. Which runtime does is the app's
`model: { runtime, name }` — `{ runtime: 'codex', name: 'gpt-6-luna' }` is the cheap everyday pick
for extraction and scheduled jobs. Absent, it is the local Claude
Code CLI — the runtime build mode already depends on, and the one that asks for no API key; the prompt
goes in on stdin and the call runs in a temporary directory, so neither `ps` nor the app's folder
is part of it. When no model can answer — the runtime is missing, times out, or gives nothing the
schema accepts — it throws `ModelUnavailableError`. Catch it and store the failure as a state of
the record: the text a person sent is worth keeping whether or not the structure came back.

Photos go in next to the text as `images: string[]` — absolute paths on the server's disk, up to
10, read by the runtime itself and never copied. A runtime that reads no images throws
`ModelUnavailableError`; a path that is missing, unreadable or not absolute is `InvalidError`.

## Speech to text

A microphone on the chat composer, turning speech into text through whatever service the app names:

```ts
export default { speech: { provider: 'whisper', url: 'http://127.0.0.1:8878', language: 'pt' } }
// or the hosted API, whose key the server reads from the environment by name:
export default { speech: { provider: 'openai', apiKeyEnv: 'OPENAI_API_KEY', model: 'whisper-1' } }
```

`whisper` is any server with the faster-whisper HTTP shape (`POST <url>/transcribe`, multipart `file`
and optional `language`, answering `{ text }`); Golem probes its `/health` once at startup and logs one
line, but a service that is down never stops the app from booting. `openai` posts the same multipart to
`<url ?? https://api.openai.com/v1>/audio/transcriptions`.

The recording goes to `POST /api/speech/transcribe` as raw bytes with its own `Content-Type`, capped at
15 MB and answering `{ text }` or `{ error }`; it takes the same origin and session checks as a record
write. The composer dictates live: while a person speaks it posts a 16 kHz mono `audio/wav` of the last
seconds about every 1.5 s, one request at a time and never retried, then the whole take once when they
stop. A request the browser aborts is dropped at the speech service too. Without `speech` in `golem.config.ts` the route answers 404 and the composer shows no microphone.

## Knowledge files

Markdown the app keeps in its own folders, committed to Git with the code. Opt in from `src/server/index.ts`; only trusted server code names the folders:

```ts
export default {
  knowledge: { handbook: 'knowledge' }, // root name → directory inside the app
  authorize: ({ operation, principal, record }) =>
    !operation.startsWith('knowledge.') || !record?.path?.startsWith('staff/') || principal.groups.includes('staff'),
} satisfies AppServerModule
```

That adds four operations on the usual invoke path. `authorize` sees `record = { id: '<root>/<path>', root, path }` on every call, including for a file not created yet, and again per file for `list` and `search`, where `false` hides it.

| Operation | Input | Result |
| --- | --- | --- |
| `knowledge.list` | `{ root, folder? }` | `{ rows: [{ id: path, path, title, type, version }] }` |
| `knowledge.search` | `{ root, text, limit? }` | `[{ path, line, text }]`, lines are 1-based |
| `knowledge.read` | `{ root, path }` | `{ id: path, root, path, body, version, sha256, type, title }` |
| `knowledge.write` | `{ root, path, body, expectedVersion }` | the file as read; `expectedVersion: 0` creates |

- **Paths** are relative `.md` paths. `..`, hidden segments, absolute paths and backslashes are refused. Nothing between the app root and a file may be a symlink, the configured root included, and a file with a second hard link is refused, so each file has exactly one path. File text is data for the reader and the agent, never instructions to Golem.
- **Versions**: `version` counts the contents Golem has seen, kept in the internal `_knowledge` collection. An edit made on disk shows up as a new version on the next read or save. A write sent with an older version is refused with `VersionConflictError` carrying the current file, so nothing is overwritten.
- **Limit**: Golem's own writes are serialized per file and the disk bytes are compared again right before an atomic rename. An editor outside Golem is not locked: a save from it that lands in that last instant is overwritten. One server process per app.
- `type` and `title` come from the file's frontmatter (see [the knowledge recipe](knowledge.md)); `title` falls back to the first `#` heading, then the file name.

In the browser, `knowledge` from `golem-kit/client` is a golem-ui `RecordsAdapter`: `collection` is the root name, `id` the path, `body` the text. Use it with `Editor` (versioned saves; a conflicting save is merged line by line) and with `RecordList` for navigation:

```tsx
<Editor config={{ collection: 'handbook', id: 'guides/opening.md' }} adapters={{ records: knowledge, clock }} />
```

## Showing a source in the person's view

An agent can offer to open a knowledge file with a passage highlighted. The person accepts or dismisses the offer; nothing moves until they accept, and only the view where they accepted moves.

- **Conversations** belong to the agent runtime. It installs `app.views.useConversations({ owner(request, principal), owns(conversation, owner) })`: `owner` derives a trusted key from the real request and its server-resolved principal (an account id, or a key for the runtime's own browser cookie, which is how anonymous visitors are told apart), `null` to refuse; `owns` says whether that key owns the conversation. Until they are installed, no view opens and no offer is made.
- **View**: each browser tab showing a conversation calls `openView(conversation, listener)` from `golem-kit/client`. The server issues an unguessable view id bound to the tab's principal and sign-in session, its owner key and that conversation. Every later call on the view checks all three again.
- **Message**: before accepting a chat message that names a view, the runtime calls `app.views.bound(view, { principal, owner, conversation })` and refuses the message when it is `false`.
- **Offer**: the runtime builds the agent's tools with `app.agentTools(principal, { owner, conversation, view })`, `view` being the one the message came from. With knowledge configured, this adds `view.actions` (the catalog, no data) and `view.request { action: 'source.open', input: { root, path, quote? | line?, endLine? } }`; the same call is `app.views.request({ principal, owner, conversation, view }, action, input)`. The server reads the file as the principal first; a denied or missing file refuses with the same `Cannot open that source`. The offer `{ id, conversation, input: { root, path, line, endLine } }` goes to that one view. Without `view` it is only returned (`delivered: false`) for the chat to show.
- **Answer**: `answer(offer, true)` from the view checks the person and the file again, then sends `apply` to that view only. If the file changed since the offer, the offered lines are found again where they now are; if they are gone, the answer fails with `VersionConflictError` and the agent has to offer again. Consent is per offer; an unanswered offer expires after ten minutes, and a closed tab's view is dropped. Render the file with `Editor` and move to `line`–`endLine`. `apply` carries the file `version` those lines were counted in and their `text`. Accepting may be what notices a change on disk, so give `Editor` the `focus` once the file it shows has that version, or the passage is marked in the text it is about to replace. When the person has unsaved edits the lines on screen differ from the file's: find `text` in the draft and focus there, or open without a mark when it is not there.

## UI actions: pointing the app at one of its own screens

An app declares the screens an agent may open, and the browser registers a handler for each. The agent
asks for one and the screen changes, in the tab the message came from and nowhere else. Navigating is a
round trip — the person asks again and they are back — so it needs no permission; a one-way door
(deleting, sending, paying) is declared `confirm: true` and shows **Open** / **Dismiss** first.

```ts
// src/server/index.ts
import { z, type AppServerModule } from 'golem-kit/server'

export default {
  operations: [archive],
  views: [{
    name: 'note.open',
    description: 'Open one note full-screen. Use when the person asks to see, open or go to a note you named.',
    input: z.object({ id: z.string() }),
  }, {
    name: 'note.archive',
    description: 'Archive one note. Use when the person asks to put a note away.',
    input: z.object({ id: z.string() }),
    confirm: true, // a one-way door: the person taps Open first
  }],
} satisfies AppServerModule
```

```tsx
// src/app.tsx
import { views } from 'golem-kit/client'

useEffect(() => views.on('note.open', ({ id }) => setRoute({ screen: 'note', id })), [])
```

- **Names** are namespaced like operations (`note.open`). `source.*` is Golem's own. `views` is validated with
  the rest of the module on reload: a bad declaration keeps the old module serving.
- **`description`** is what the agent reads to decide when to use the action, and its first sentence is the
  line the offer shows the person. Write it as the app's own words.
- **`input`** is a zod schema. An agent's input is parsed against it, and a refusal goes back as the zod
  message, so the agent can correct itself.
- **`confirm`** defaults to false: the action applies the moment the agent asks, and a transient line under
  the chat names what moved. With `confirm: true` the person gets **Open** / **Dismiss** and nothing runs
  until they accept. `source.open` always asks, whatever the app declares.
- **`views.on(name, handler)`** returns a function that unregisters the handler. Each tab publishes the names
  it handles. An action no open tab handles is refused when an agent asks for it, with a message the agent
  can repeat to the person.
- **Asking** is the same `view.request` the `source.open` offer uses: `view.actions` lists the app's actions
  beside it, each with its `confirm`, and a terminal agent runs `./golem show <action> key=value…` (see
  `agents.md`), whose launch brief marks each action *runs at once* or *the person confirms first*.

## Accounts

Optional local accounts: email and password, server sessions, roles and groups. Without `accounts` in `golem.config.ts` the app stays anonymous and nobody signs in.

```ts
export default {
  title: 'Field Notes',
  accounts: {
    guests: false,       // default: signed-out visitors see only the sign-in screen
    allowSignUp: false,  // default: people join through invite links
    groups: false,       // default: no Groups editor in Admin; true shows one
    roles: [             // golem-ui Auth roles; ids are unique
      { id: 'member', label: 'Member' },
      { id: 'builder', label: 'Builder' },
      { id: 'admin', label: 'Admin', manages: true },
    ],
  },
  origin: 'https://notes.example.test', // only when served behind a proxy or HTTPS; see below
}
```

The roles above are the default. A role with `manages: true` may invite, change roles and groups, remove members, and build. The `builder` role may build. Every other role is for the app's own `authorize`. At least one role must manage, and the last member holding one cannot be demoted or removed. An invite carries its role. A sign-up without one (`allowSignUp: true`) gets the first role that neither manages nor is `builder`, whatever the order.

- **guests: false**: `invoke` refuses `anonymous` with `UnauthorizedError` on every path (HTTP, agent tools, server code). Signed-out `/api/app/*` calls, the change stream included, answer 401, and the shell shows golem-ui's sign-in screen.
- **guests: true**: signed-out callers run as `anonymous` through `authorize`. The default `authorize` allows everything, so write one that refuses what guests may not do.
- **Policy** stays in `authorize`: check `principal.roles`, `principal.groups` and `record`. Without an `authorize`, every signed-in member may do everything.
- **Build mode** needs a signed-in member who may build; `/api/runtime` and every `/api/sessions` route answer 401 or 403 to anyone else. A build conversation belongs to the member who started it. Conversations saved before accounts were enabled are visible to managers only. Losing build access, or signing out everywhere, interrupts a running build turn.
- **Managing**: managers get a Admin item in the shell menu row: golem-ui's member list for invites, roles, password resets and removal, and **Scheduled jobs**. With `groups: true` it also shows a Groups editor (comma-separated groups per member). The flag only gates that editor: `principal.groups` and the members' groups work either way. Apps can use `identity` and `setGroups` from `golem-kit/client`.
- **Identity in the UI**: `identity` from `golem-kit/client` is golem-ui's `IdentityAdapter`. Pass it to `Auth.Guard` or `Timeline`. It exposes nothing a server rule trusts.

### What each role sees

`authorize` guards every operation. Three things outside operations take a role list or ask `authorize` too:

```ts
// golem.config.ts
export default {
  title: 'Clinic',
  accounts: { roles: [{ id: 'family', label: 'Family' }, { id: 'coach', label: 'Coach' }, { id: 'admin', label: 'Admin', manages: true }] },
  brain: { roles: ['family', 'admin'] }, // `brain: true` is everyone signed in
  chat: { provider: 'tmux', roles: ['family', 'admin'] },
}

// src/app.tsx
export const screens = [
  { id: 'timeline', label: 'Timeline' },                                // everyone signed in
  { id: 'billing', label: 'Billing', roles: ['family', 'admin'] },
]
```

- **`brain.roles`**: every `/api/brain/*` route, the events stream included, answers 403 to a member without one of them (401 signed out), and the shell leaves the Brain item out of their menu. The roles must be ones `accounts.roles` declares; a typo fails at load.
- **`chat.roles`**: the same rule for normal-mode chat. Builder mode keeps its own permission.
- **A screen's `roles`**: the shell lists the screen, and routes `?screen=` to it, only for a member holding one. Otherwise the app gets its first screen. The list is re-read whenever the signed-in member changes, a role change included. This is presentation: the data behind the screen is still `authorize`'s to refuse.
- **The change stream** (`/api/app/changes`) asks `authorize` before each event: operation `changes.watch`, input `{ collection }`, `record: null`, `via: 'http'`. A refused event is not sent, so the reader never learns that collection changed. Golem's own collections arrive the same way (`_files` for files, `_jobs` for jobs), so a rule that refuses unknown operations has to admit `changes.watch` for those it wants live.

### First admin and recovery

When the store has no account yet, `./golem dev` prints a one-use admin invite link that expires in 24 hours. Open it and sign up. There are no default credentials. A running app never creates another admin link by itself. If every admin is locked out, stop the server and run `GOLEM_ADMIN_INVITE=1 ./golem dev`. It prints a fresh admin invite link to the terminal only. Anyone who can start the server already owns `.golem/data`.

### Agents and jobs

- `app.agentTools(principal)` refreshes the principal before every call. A principal with a `session` works only while that browser session is live; after sign-out its calls fail with `UnauthorizedError` and never fall back to anonymous.
- Server-owned work that acts for a person (a job; see [Jobs](#jobs)) stores the account id and calls `app.resolveAccount(id)` on every run. It gets the current roles and groups, no session, and `ForbiddenError` once the account is removed. Nothing a browser sends becomes a principal.
- Work the app declares for itself (a system schedule; see [System schedules](#system-schedules)) runs as `{ kind: 'system', id: 'system', name: 'System' }`. No request, agent or account ever becomes it.

### Security boundary

- Passwords are hashed with Node's scrypt and a random salt.
- The session cookie is a random 256-bit token. It is `HttpOnly` and `SameSite=Lax`, is `Secure` when `origin` is https, and expires after 14 days. The server stores only its SHA-256 in the reserved `_sessions` collection. Sign-out and member removal delete it.
- Accounts, sessions and invites live in reserved `_` collections. The records operations refuse those collections, and the change stream never names them.
- Five failed sign-ins lock that email, and separately that client address, for 15 minutes.
- Browser writes must come from this origin. Without `origin`, the `Origin` header must match the `Host` header. Behind a proxy, set `origin` to the public origin; then it is the only one accepted. Forwarding headers such as `X-Forwarded-For` are never read, so behind a proxy the per-address lockout counts the proxy's address.
- A member who forgets their password gets a new one from a manager, not by email: **Reset password** in the member list mints a one-use link, good for 24 hours, that opens the sign-in card in "choose a new password" mode. The account keeps its id, email, roles and groups — so whatever the app tied to that id survives — and every session it had is revoked, so an open browser elsewhere is signed out.
- This protects one app's data between people who use it. It is not a hosted identity provider: there is no email verification, self-service password reset, external sign-in or two-factor. Server code and anyone with the data directory can read everything.

## Jobs

Optional server-side work that keeps running when the browser closes: one run now, or on a schedule. The app owns each job; a caller picks a job and its input, never the operation or who it acts for.

Schedules come in two kinds:

- **User schedules**, made at runtime through `jobs.schedule` by a signed-in person (or a guest, for `anonymous` jobs). Each belongs to that account and runs as it.
- **System schedules**, declared in code on the job (`schedule: { cron, timezone }`). They belong to no account, run as the `system` principal, and admins manage them. See [System schedules](#system-schedules).

```ts
// src/server/index.ts
export default {
  operations: [generate],
  jobs: [{ name: 'sample-notes', description: 'Write a batch of sample notes.', operation: 'notes.generate' }],
} satisfies AppServerModule
```

```ts
type JobDefinition = {
  name: string
  description: string
  operation: string          // a registered app operation
  anonymous?: boolean        // guests may start it when the app has accounts; runs act as anonymous
  missed?: 'skip' | 'once'   // default 'skip'
  schedule?: { cron: string; timezone: string; input?: unknown } // a system schedule; see below
}
```

From the browser, `jobs` in `golem-kit/client` wraps the builtin operations: `jobs.start(job, input)`, `jobs.schedule(job, { every: seconds } | { cron, timezone }, input)`, `jobs.unschedule(id)`, `jobs.runs({ job?, scheduleId?, limit? })`, `jobs.cancel(id)`, `jobs.resolve(id, 'retry' | 'dismiss')`, `jobs.list()` and `jobs.subscribe(listener)`. Each is an ordinary operation (`jobs.start` and so on), so it goes through `authorize`. For `jobs.cancel`, `jobs.resolve` and `jobs.unschedule`, `authorize` also gets the run or schedule as `record`.

- **Who a run acts for.** A signed-in caller's account id is stored with the run or schedule. Every run calls `app.resolveAccount(id)`, so it gets that account's current roles and groups and needs no live session. Then it calls the operation through `invoke` with `via: 'server'`. If the account was removed or lost a role, the run fails with that error. Anonymous callers run as `anonymous`. In an app with accounts, they need `anonymous: true` on the job and `guests: true`.
- **Visibility.** People see, cancel and settle only their own runs and schedules, and `authorize` can narrow that further. Run state lives in the reserved `_job_runs` and `_job_schedules` collections, which `records.*` refuse. The change stream names only `_jobs`.
- **Operation context.** A run passes `context.job = { runId, key, signal, progress }` to the operation. Call `await job.progress({ done, total, message })` to report progress. `key` stays the same across an explicit retry and is unique for each scheduled slot, and it is a valid record id. Write with ids derived from it (`${key}-${index}`) so a retry skips work already done. Golem makes no exactly-once promise.
- **Cancel** aborts `job.signal`, and nothing more. The run stays `running`, with `cancelRequested`, until the operation returns or throws. Pass the signal on (`fetch`, `timers/promises`) or call `signal.throwIfAborted()` between steps. An operation that ignores the signal finishes as `succeeded`. Writes already made stay.
- **Statuses:** `running`, `succeeded`, `failed` (with `error`), `cancelled` and `interrupted`.
- **Stopping the server** aborts every running operation's `signal` and records nothing more. An operation that ignores the signal keeps going until the process exits, and calls it already made to other services may still complete.
- **Restarts.** A run still `running` when the server stopped becomes `interrupted` at the next start. Its effects may be partial, so it never runs again by itself. `jobs.resolve(id, 'retry')` starts a new run with the same input and `key`, and `'dismiss'` leaves it as is. Only one retry is accepted per interrupted run.
- **Schedules** persist across restarts. `every` is in seconds, 10 or more, counted from when the previous slot fired. `cron` uses five fields, or six with seconds, parsed by [croner](https://github.com/hexagon/croner), and needs an IANA `timezone`, such as `'Europe/Lisbon'`.
- **Overlap** is skipped. A slot is skipped and recorded as `lastSkippedAt` while an earlier run of the schedule is still running (cancelling included) or is interrupted and not yet settled. An unsettled interrupted run pauses its schedule.
- **Missed slots** are slots that passed while the server was down. With `skip`, the schedule waits for the next slot and records `lastMissedAt`. With `once`, it runs one catch-up at start.
- **Reload** validates `jobs` with the rest of the module. A bad definition keeps the old module serving. A schedule or interrupted run remembers the operation it was made with. If its job is removed or now names another operation, it never runs. The schedule records the reason as `error` and skips each slot. To pick up the change, schedule the job again.
- **Owner removed.** A user schedule whose account was removed no longer runs. Each slot is skipped, and the schedule's `error` says `Owner removed`. It appears in the admin list flagged `owner: 'removed'`, and an admin deletes it with `jobs.admin.remove`.
- Finished runs are kept; there is no retention limit yet.
- Jobs do not send notifications, export data or call external services unless the app's own operation does.

### System schedules

A periodic task of the app itself (a nightly digest, a daily rollup) is declared on its job, not created by a person:

```ts
jobs: [{
  name: 'daily-digest', description: 'Summarise yesterday.', operation: 'digest.build',
  schedule: { cron: '0 6 * * *', timezone: 'Europe/Lisbon', input: { days: 1 } },
}],
```

- **Code is the source of truth.** At every start and reload, golem keeps exactly one schedule per declared job, stored with a fixed id and no `accountId`. Two boots leave one schedule. A changed `cron`, `timezone`, `operation` or `input` updates it and recomputes the next slot. A paused schedule stays paused. Removing `schedule` (or the job) removes the stored schedule. Nobody changes the cron at runtime.
- **Runs act as `system`.** Each run calls the operation with `principal = { kind: 'system', id: 'system', name: 'System' }` and `via: 'server'`. Use `principal.name` when a record should say who wrote it. Overlap, missed slots, the `job` context and the run statuses work as for user schedules.
- **Admit it in `authorize`.** Without an `authorize`, every operation admits it. A rule that checks roles has to name it, because `system` has no roles:

  ```ts
  authorize: ({ operation, principal }) =>
    !adminOnly.has(operation) || principal.kind === 'system' || (principal.kind === 'user' && principal.roles.includes('admin')),
  ```

- **Admins manage them.** A member with a role that `manages` accounts sees them under **Admin › Scheduled jobs** in the shell. There they pause and resume a schedule, run its job now, retry its last failed run, read its recent runs and delete orphaned user schedules. In an app without accounts, the local person is the admin. The operations, each refused to anyone else with `ForbiddenError`:

  | Operation | Input | Does |
  | --- | --- | --- |
  | `jobs.admin.list` | `{}` | System schedules (`owner: 'system'`) and user schedules whose owner was removed (`owner: 'removed'`), each with `cron`, `timezone`, `nextRunAt`, `paused` and `lastRun { id, status, error, startedAt, finishedAt }`. |
  | `jobs.admin.pause` | `{ id, paused }` | Pauses, or resumes from the next slot after now. |
  | `jobs.admin.run` | `{ id }` | Runs the job now as `system`, paused or not; refused while a run of it is running or unsettled. The run records `startedBy`. |
  | `jobs.admin.retry` | `{ id }` (a run) | Retries a failed, cancelled or interrupted system run with the same input and `key`. |
  | `jobs.admin.runs` | `{ job?, scheduleId?, limit? }` | Recent system runs, newest first. |
  | `jobs.admin.remove` | `{ id }` | Deletes a user schedule whose owner was removed. |

  From the browser: `jobs.admin.list()`, `.pause(id, paused)`, `.run(id)`, `.retry(runId)`, `.runs(query)` and `.remove(id)` in `golem-kit/client`. They go through `authorize` like every operation. System schedules and runs never appear in `jobs.list` or `jobs.runs`, and `jobs.unschedule`, `jobs.cancel` and `jobs.resolve` do not reach them.

## Errors

Throw these from `golem-kit/server`; the HTTP status and the browser error follow from the name.

| Error | Status | Meaning |
| --- | --- | --- |
| `InvalidError` | 400 | Bad input, name, id, folder or path segment |
| `UnauthorizedError` | 401 | Not signed in, or the session ended |
| `ForbiddenError` | 403 | `authorize` returned false |
| `NotFoundError` | 404 | No such record, file or operation |
| `VersionConflictError` | 409 | `expectedVersion` no longer matches; carries `current` |
| `RecordRefusedError` | 422 | A business rule refused the write; `fields` name the controls |
| `ModelUnavailableError` | 503 | No model could answer `context.model` |

Any other thrown error answers 500 with a generic message and is logged on the server.

## Server code reload

After a successful build-mode turn, the dev server rebuilds the browser, then bundles `src/server/index.ts` with every local file it imports and swaps the new operations and hooks in place. Stores, open change streams and conversations continue. Packages stay shared with the running server. If the new module fails to load or validate, the old one keeps serving and the conversation shows the error instead of refreshing. Outside build mode, restart `./golem dev` after editing server code.

## Adding a capability

1. Put shared record shapes in `src/shared/`.
2. Define the operation in `src/server/`, naming its `record` when it acts on one, and add it to `operations`.
3. Add any access rule to `authorize` in terms of `principal`, `operation` and `record`.
4. Call it from the UI with `invoke('<name>', input)`; use `records` and `files` for plain CRUD and uploads.
5. Exercise it in the browser: create, edit, reload the page, restart `./golem dev`, and confirm the data is still there.
