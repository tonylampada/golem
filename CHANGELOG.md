# Changelog

## 0.3.0

- The chat composer is golem-ui 0.3.0's bottom sheet: one line at rest (paperclip, field, mic, send), a grabber that drags it to any height, and dictation that writes live into the same field. ✕ discards the take, ■ keeps the text for editing, ↑ sends. Needs golem-ui 0.3.0.
- Speech to text follows the new dictation. `POST /api/speech/transcribe` now receives 16 kHz mono `audio/wav` (forwarded to the speech service as `audio.wav`): the last seconds about every 1.5 s while the person speaks, one request at a time and never retried, then the whole take once. A request the browser aborts (a discarded take, a preview the final text overtook) is aborted at the speech service too instead of running out its 60 s. `speech` in `golem.config.ts` is unchanged; a whisper server that decoded webm must also decode WAV (faster-whisper does).
- The paperclip's upload row sits inside the sheet and opens from the composer's paperclip; attaching and pasting a screenshot work as before.
- The composer's words stay golem-ui's English defaults: golem has no setting for them yet.

## 0.2.22

- Fix: after upgrading golem-kit under pnpm, a claude or codex agent left running kept calling its turn-end hook at the old versioned store path (`node_modules/.pnpm/golem-kit@X/…`), which the upgrade deleted. Every turn end failed with MODULE_NOT_FOUND, so the chat waited on a turn that never ended and the next message sat until someone pressed Stop. The hook and the codex notify relay are now installed by the project's `node_modules/golem-kit` link, which follows upgrades.

## 0.2.21

- A screenshot pasted into the chat composer (Ctrl+V) attaches and uploads like one picked with the paperclip: the shell hands golem-ui 0.2.4's `pasted` files to `Upload.Picker`'s `incoming`. Needs golem-ui 0.2.4.

## 0.2.20

- Fix: a tab still running the page from before 0.2.19 (or a failed message it left in the outbox) sent golem-ui's placeholder chip ids (`att-…`), and the server answered `Unknown attachment "att-…"`. Such a chip is now refused with "<file> never reached this conversation: reload the page and attach it again", and stored messages carrying one are dropped from the outbox instead of retried forever.

## 0.2.19

- Fix: the chat's paperclip uploaded nothing (golem-ui's built-in one stages a name and a size), a message with only a file was refused ("text must be a non-empty string"), and attachments never reached the agent. The composer now hosts `Upload.Picker` against `PUT /api/sessions/<id>/attachments`, which keeps the file under `.golem/attachments/<conversation>/` (20 MB cap; never the app's `files` store or `authorize`); a message may be only files; and a terminal agent's turn ends with each file's name and path on disk, so claude or codex opens the screenshot itself. The person's bubble shows only the chips. The API assistant (`chat: { provider: 'anthropic' }`) gets no paperclip and refuses attachments until it can take images.

## 0.2.18

- `claude: { configDir }` in `golem.config.ts` puts an app's Claude Code sessions on their own Claude account: every `claude` it starts gets `CLAUDE_CONFIG_DIR` (on the tmux launch line too, which the server's own env never reached), and transcripts and output styles are read from that directory. Absent, `~/.claude` as before.

## 0.2.17

- Fix: a claude agent whose transcript Claude Code deleted (it keeps 30 days by default) came back as "[pane gone]" for good: `--resume` printed "No conversation found", golem waited 45s, killed the window and kept the dead id. A dead agent whose transcript is gone now starts a fresh conversation with the charter and stores the new id; the conversation's earlier memory is lost, its chat history is kept. A resume that hits "No conversation found" fails at once instead of after 45s.

## 0.2.16

- Fix: 0.2.15 passed the invite and reset expiry lines at the root of the `Auth` config, where golem-ui's strict schema rejects them, so every app with accounts showed a config error instead of the app. They now go under `copy`, and golem depends on golem-ui 0.2.3, the first that knows them.

## 0.2.15

- The Admin view's Groups editor is opt-in: `accounts: { groups: true }` in `golem.config.ts` shows it, and it is off by default. Group data, `principal.groups` and `setGroups` are unchanged; only the editor is hidden. `/api/auth/me` reports the flag as `accounts.groups`.
- **Admin › Scheduled jobs** reads on a phone: one compact card per schedule with the job name, the cron in words when it is a common shape ("every day at 06:00, America/Sao_Paulo") beside the raw cron, next and last run on a line each with the run status as a coloured pill, the error if any, and a small row of actions. Light and dark.
- The Auth card's invite and reset links state their real lifetimes: `inviteExpiry: 'One use. Expires in 7 days.'` and `resetExpiry: 'One use. Expires in 24 hours.'` (golem-ui PR #6 renders them; an older golem-ui ignores them).

## 0.2.14

- `brain: { roles: [...] }` in `golem.config.ts` keeps the brain to those account roles: every `/api/brain/*` route, events included, answers 403 to anyone else, and the shell leaves the Brain item out of their menu. `brain: true` is unchanged.
- An app screen may carry `roles?: string[]`. The shell lists it, and routes `?screen=` to it, only for a member holding one, and re-checks when the signed-in member or their roles change. A screen without `roles` is everyone's.
- `/api/app/changes` asks the app's `authorize` before each event (operation `changes.watch`, input `{ collection }`) and drops the refused ones. An `authorize` that refuses unknown operations must now admit `changes.watch` for the collections it wants live, `_files` and `_jobs` included.

## 0.2.13

- System schedules: a job declares its own `schedule: { cron, timezone, input? }` in `src/server/index.ts`, and golem keeps exactly one stored schedule for it at every start and reload. It belongs to no account and runs as the new `system` principal (`{ kind: 'system', id: 'system', name: 'System' }`), so deleting a person no longer kills the app's periodic work. Apps whose `authorize` checks roles must admit `principal.kind === 'system'` for the operations those jobs call.
- Admins (a role that `manages`) get **Admin › Scheduled jobs**: each system schedule with its cron, timezone, next run and last run (status and error), and pause/resume, run now, retry and recent runs. Backed by the `jobs.admin.*` operations and `jobs.admin` in `golem-kit/client`. Changing the cron stays a code change.
- A user schedule whose owner account was removed stops failing a run every slot. It skips with `Owner removed`, shows in the admin list flagged as such, and an admin deletes it.

## 0.2.12

- `context.model.extract` hands the CLI the call's schema in the strict form structured output takes (codex `--output-schema`, claude `--json-schema`), so the answer is valid JSON of that shape by construction instead of by request. Optional properties travel as nullable and come back absent; zod still checks the result. A schema strict output cannot state runs as before.
- Turning Builder off only hides the builder: a turn in flight finishes instead of being killed. A conversation parked mid-turn (another one took the window, `/reset`) records why, shown like an interrupted turn.

## 0.2.11

- The manifest link carries `crossorigin="use-credentials"`: behind a login gate (Cloudflare Access, the app's own session) Android Chrome fetched the manifest and icon without cookies, got the login page and fell back to a letter; with the cookie sent, the home-screen icon works there too. iOS never needed it.

## 0.2.10

- An app added to an iPhone home screen shows its own icon and name and opens standalone. Drop one square PNG (1024 recommended) in the app directory — `icon.png` to commit it, `.golem/icon.png` to keep it out of git — or point `icon` at another path; the dev server serves it at `/icon.png` as it is and builds `/manifest.webmanifest` from the app's `title` and the PNG's own size, then writes the icon, manifest and Apple meta tags into the page head. With no PNG found, only the `<title>` changes. In standalone the page runs under the status bar and the home indicator: the Shell already pads both edges, and `.golem-shell` now takes `100vh` there, because `100dvh` reports the pre-chrome viewport in a home-screen app.

## 0.2.9

- Speech to text, when the app asks for it: `speech: { provider: 'whisper', url }` (any faster-whisper HTTP server) or `speech: { provider: 'openai', apiKeyEnv }` puts a microphone on the chat composer, and `POST /api/speech/transcribe` turns the recording into text behind the same origin and session checks as a record write. The service is probed once at startup and logged, never blocking the boot; without `speech` the route answers 404 and no microphone is shown. Pins golem-ui 0.2.2, whose `Chat` takes the `transcribe` prop.

## 0.2.8

- A UI action an agent asks for applies at once, in the tab the message came from, with a transient line under the chat naming what moved. Navigating is a round trip the person undoes by asking again, so it needs no permission. An action the app declares `confirm: true` — a one-way door such as deleting, sending or paying — keeps the **Open** / **Dismiss** offer, as does `source.open`. The terminal agent's launch brief marks each command *runs at once* or *the person confirms first*, and `./golem show` says which happened.

## 0.2.7

- The read-only terminal chat profile lets a Claude agent run `./golem show` as well as `./golem say`, so the screen it offers is not refused by its own launch flags.

## 0.2.6

- An agent can point the app at one of its own screens. The app declares them (`views: [{ name, description, input }]` in `src/server/index.ts`) and registers a handler per tab (`views.on('nota.open', ({ id }) => …)` from `golem-kit/client`); a terminal chat agent asks with `./golem show <action> key=value…`, the API assistant through `view.request`, and its launch brief lists the app's actions with the exact command. The person sees **Open** / **Dismiss** under the chat in the tab the message came from, and only their tap changes the screen. An action no open tab handles is refused when the agent asks, so it can say so.

## 0.2.5

- A manager resets a member's password from the member list instead of removing and re-inviting them. **Reset password** mints a one-use link, good for 24 hours, that opens the sign-in card in choose-a-new-password mode; the account keeps its id, email, roles and groups, and every session it had is revoked. New: `accounts.reset`, `POST /api/auth/members/<id>/reset` and `POST /api/auth/password`, on golem-ui 0.2.1.

## 0.2.4

- Chat and builder no longer fight over one Stop hook: the turn-end relay asks tmux which window it ran in instead of trusting the key baked in when it was installed, so a chat message sent after the builder was opened gets its reply and the composer unlocks. `installHooks` also keeps exactly one entry for itself, matched by script name, so a source-pin change between releases replaces it instead of stacking another.

## 0.2.3

- A model pin follows its agent: change `chat.agent` (or `agents.builder`) and the conversation saved on the old agent is retired on the next start instead of resumed with the new agent's pin. It stays readable in `.golem/conversations.json`, marked, and the next message opens a fresh conversation on the configured agent.
- `chat: { provider: 'tmux', sandbox: 'none' }` launches the chat agent on the builder's bypass profile, for boxes where the CLI's own sandbox cannot start.

## 0.2.2

- An app pins the model its terminal agents run on: `chat: { provider: 'tmux', agent, model }` for normal-mode chat and `agents.builderModel` for the builder. The pin rides the launch args (`-m` for Codex, `--model` for Claude Code) and is replayed on resume.

## 0.2.1

- `./golem` runs on a fresh `pnpm install`: the installed entry resolves `tsx` from golem-kit's own tree instead of the app's `node_modules/.bin`.
- `init` leaves a typecheckable app: a `tsconfig.json`, `src/globals.d.ts`, `dev`/`build`/`lint`/`typecheck` scripts, and the `typescript`, `@types/node`, `@types/react` devDependencies they need.
- `./golem build` sees the app's own `src/*.d.ts`, so an app can `import './app.css'` without `@ts-ignore`.
- The new-app scaffold uses only classes golem-ui's packaged stylesheet ships; an app styles the rest with its own CSS.

## 0.2.0

- `golem-kit/server` export and an `exports` map, so an app imports the backend by name instead of by path.
- App backend: records, files and server-defined operations, documented in `docs/app-backend.md`.
- App server code can call a model: `context.model.extract` takes free text and returns a schema-shaped value; the app chooses the model, and reads images too.
- Durable scheduled and long-running app jobs, with their runs visible in the sample app.
- Optional local accounts, groups and build access: invites, open sign-up, guests refused from `invoke`, signed-out and demoted pages cleared live.
- App brain: a `brain/` Open Knowledge Format bundle served read-only, a Brain reader beside the app, and agent citations rendered as source chips.
- Knowledge files and consented source views: sources offered from chat, opened only on consent, drafts kept across switching and closing, symlinked roots refused.
- Ordinary chat: an API agent limited to the app's listed operations, configured apart from the builder.
- Chat belongs to a role: `chat.roles` gates every chat route, and build keeps its own permission. No chat means no chat rights.
- Tmux chat provider: one persistent agent session per app (`golem-<app>`), `golem say` to post back into it, `/reset`, and resume of legacy harness refs into `golem-<app>:builder`.
- Normal-mode tmux chat runs read-only, with a launch profile per window replayed on resume.
- Terminal popup in build mode: a live tmux pane stream, with keys going straight to the pane.
- Browser shell bottom bar: the app / Brain / Admin in the menu row, Builder and theme in the gear; an app with more than one screen gets its own items.
- Builder mode is app state, with a Shell toggle and an app-defined normal chat.
- Build-mode chat: a Stop pill via `chat.interrupt`, and a one-row compact header at 320px chat width.
- Build mode reloads the page only when the bundle changed, and paints the theme before the first frame.
- Persistent dark mode toggle, and the framework's dark styles packaged.
- Source mode covers the app's own code, not just the shell (`GOLEM_SOURCE`, `GOLEM_UI_SOURCE`).
- Claude Code runs builds beside Codex; a new conversation picks its agent.
- App server code reloads after build-mode rebuilds, and the last good module is kept when an edit is malformed.
- Shared architecture lint (`golem-kit/eslint`, `./golem lint`) and an App DNA template in new apps.
- New apps install `golem-ui` directly, pinned to the version golem-kit builds with.
- Requires `golem-ui` 0.2.0.

## 0.1.1

First published release: the local CLI, the dev server, the browser shell and the Codex build session.
