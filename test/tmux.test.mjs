import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { Session, SessionManager } from '../src/runtime/session.ts'
import { TmuxBackend, builderInstructions } from '../src/runtime/tmux.ts'

const fake = createRequire(import.meta.url)('../src/runtime/harness/fake.js')

test('tmux backend spawns once, resolves a send at turn end, restores from its ref, and detaches without killing', async () => {
  fake.reset()
  const backend = new TmuxBackend('/tmp', 'claude', undefined, { harness: fake, api: 'http://127.0.0.1:1' })
  const events = []
  const session = new Session('claude', backend, 'abc', true)
  session.subscribe((event) => events.push(event))
  await session.start()
  const ref = session.snapshot().harness
  assert.equal(ref.session, 'golem-tmp')
  assert.ok(ref.resumeId)
  assert.equal(fake.transcript(ref)[0], builderInstructions('/tmp'))
  assert.match(builderInstructions('/tmp'), /golem say/)

  await session.send('hello')
  assert.equal(fake.transcript(ref).at(-1), 'hello')
  session.receive({ type: 'message', text: 'pong' })
  assert.equal(events.at(-1).text, 'pong')

  await session.dispose()
  assert.equal(await fake.alive(ref), true, 'server stop leaves the agent running')

  const restored = Session.restore(session.snapshot(), new TmuxBackend('/tmp', 'claude', ref, { harness: fake }))
  await restored.send('again')
  assert.deepEqual(fake.transcript(ref).slice(-2), ['hello', 'again'])
  await restored.shutdown()
  assert.equal(await fake.alive(ref), false)
})

test('one agent per app: starting a second conversation parks the first, whose snapshot keeps history and resume id; a message resumes it in the same tmux session', async () => {
  fake.reset()
  const manager = new SessionManager()
  const backend = () => new TmuxBackend('/tmp/my.app', 'claude', undefined, { harness: fake, api: 'http://127.0.0.1:1' })
  const first = await manager.start('claude', backend(), true)
  await first.send('remember this')
  const ref = first.snapshot().harness
  assert.equal(ref.session, 'golem-my-app')
  await manager.parkOthers(true)
  const second = await manager.start('claude', backend(), true)
  assert.equal(second.snapshot().harness.session, ref.session, 'same tmux session, new agent')
  assert.equal(first.status, 'stopped')
  assert.equal(first.live, false)
  const snapshot = first.snapshot()
  assert.equal(snapshot.harness.resumeId, ref.resumeId)
  assert.ok(snapshot.history.some((event) => event.text === 'remember this'))
  await manager.parkOthers(true, second.id)
  assert.equal(second.live, true, 'parking others leaves the named one alone')

  await manager.parkOthers(true, first.id)
  assert.equal(second.live, false)
  await first.send('and this')
  assert.equal(first.status, 'ready')
  assert.equal(first.live, true)
  assert.equal(first.snapshot().harness.resumeId, ref.resumeId, 'resumed with its own id, not the last agent\'s')
  assert.equal(fake.transcript(ref).at(-1), 'and this')
})

test('a legacy ref (golem-<uuid>, no window) resumes into the app\'s fixed session and window, keeping its resume id', async () => {
  fake.reset()
  const cwd = '/tmp/my.app'
  const first = new TmuxBackend(cwd, 'claude', undefined, { harness: fake, api: 'http://127.0.0.1:1' })
  const session = new Session('claude', first, 'abc', true)
  await session.start()
  await session.send('remember this')
  const legacy = { ...session.snapshot().harness, session: 'golem-0f3e2a1c-legacy' }
  delete legacy.window
  await session.dispose()

  const restored = Session.restore({ ...session.snapshot(), harness: legacy }, new TmuxBackend(cwd, 'claude', legacy, { harness: fake, window: 'builder' }))
  await restored.send('again')
  const ref = restored.snapshot().harness
  assert.equal(ref.session, 'golem-my-app')
  assert.equal(ref.window, 'builder')
  assert.equal(ref.resumeId, legacy.resumeId)
  assert.equal(fake.transcript(ref).at(-1), 'again')
  assert.equal(await fake.alive(legacy), false, 'the stray legacy session is gone')
})

test('launch profile: the chat window runs read-only and never prompts; the builder keeps bypass; resume replays the recorded profile', async () => {
  const claude = createRequire(import.meta.url)('../src/runtime/harness/claude-tmux.js')
  const codex = createRequire(import.meta.url)('../src/runtime/harness/codex-tmux.js')
  const s = createRequire(import.meta.url)('../src/runtime/harness/tmux-session.js')
  assert.equal(claude.permissionFlags(undefined), '--dangerously-skip-permissions')
  assert.equal(claude.permissionFlags('readonly'), "--allowedTools 'Read,Grep,Glob,Bash(./golem say:*),Bash(./golem show:*)' --disallowedTools 'Edit,Write,NotebookEdit' --permission-mode dontAsk")
  assert.equal(codex.permissionFlags('bypass'), '--dangerously-bypass-approvals-and-sandbox')
  assert.equal(codex.permissionFlags('readonly'), '--sandbox read-only --ask-for-approval never')
  assert.throws(() => claude.permissionFlags('yolo'))

  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(`${tmpdir()}/golem-profile-`)
  s.recordSpawnArgs(dir, 'k', { permissions: 'readonly' })
  assert.equal(s.recordedSpawnArgs(dir, 'k').permissions, 'readonly')
  s.recordSpawnArgs(dir, 'k', {})
  assert.equal(s.recordedSpawnArgs(dir, 'k').permissions, undefined)

  fake.reset()
  let seen
  const spy = { ...fake, spawn: (cwd, prompt, opts) => { seen = opts; return fake.spawn(cwd, prompt, opts) } }
  const backend = new TmuxBackend('/tmp', 'claude', undefined, { harness: spy, api: 'http://127.0.0.1:1', window: 'chat', permissions: 'readonly' })
  await backend.start(() => {}, 'sid')
  assert.equal(seen.permissions, 'readonly')
  await backend.shutdown()
})

test('a pinned model rides the spawn args, in each CLI\'s own spelling (MNC-218)', async () => {
  const args = async (agent, model) => {
    fake.reset()
    let seen
    const spy = { ...fake, spawn: (cwd, prompt, opts) => { seen = opts; return fake.spawn(cwd, prompt, opts) } }
    const backend = new TmuxBackend('/tmp', agent, undefined, { harness: spy, api: 'http://127.0.0.1:1', window: 'chat', ...(model ? { model } : {}) })
    await backend.start(() => {}, 'sid')
    await backend.shutdown()
    return seen.extraArgs
  }
  assert.deepEqual(await args('claude', 'claude-opus-5-5'), ['--model', 'claude-opus-5-5'])
  assert.deepEqual((await args('codex', 'gpt-6-luna')).slice(-2), ['-m', 'gpt-6-luna'])
  assert.deepEqual(await args('claude'), [])
  assert.equal((await args('codex')).includes('-m'), false)
})

test('/reset after a restart: a restored, unresumed conversation still holds its window; the new agent takes it over (MNC-185)', async () => {
  fake.reset()
  const cwd = '/tmp/my.app'
  const backend = (ref) => new TmuxBackend(cwd, 'claude', ref, { harness: fake, api: 'http://127.0.0.1:1', window: 'chat', instructions: 'chat brief' })
  const before = new SessionManager()
  const old = await before.start('claude', backend(), false)
  await old.send('remember this')
  const ref = old.snapshot().harness
  await before.disposeAll() // server restart: tmux and the window survive, nothing is resumed yet

  const manager = new SessionManager()
  manager.restore([old.snapshot()], (snapshot) => backend(snapshot.harness))
  const restored = manager.get(old.id)
  assert.equal(restored.live, false)
  assert.equal(await fake.alive(ref), true)
  // /reset, first thing: park, then start a fresh agent in the same window.
  await manager.parkOthers(false)
  const fresh = await manager.start('claude', backend(), false)
  assert.equal(fresh.status, 'ready')
  assert.notEqual(fresh.snapshot().harness.resumeId, ref.resumeId)
  assert.deepEqual(fake.transcript(fresh.snapshot().harness), ['chat brief'], 'exactly one agent in the window, freshly launched')
  // The parked conversation still resumes with its own id when messaged.
  await manager.parkOthers(false, restored.id)
  await restored.send('and this')
  assert.equal(restored.status, 'ready')
  assert.equal(restored.snapshot().harness.resumeId, ref.resumeId, 'resumed with its own id')
  assert.equal(fake.transcript(ref).at(-1), 'and this')
})

test('installHooks leaves exactly one Stop entry for our script, whatever path the stale ones carry', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'golem-hooks-'))
  const settings = path.join(dir, '.claude', 'settings.local.json')
  fs.mkdirSync(path.dirname(settings), { recursive: true })
  fs.writeFileSync(settings, JSON.stringify({
    hooks: {
      Stop: [
        { hooks: [{ type: 'command', command: 'node /old/pin/a/turnend-hook.js /state golem-x:builder' }] },
        { hooks: [{ type: 'command', command: 'node /old/pin/b/turnend-hook.js /state golem-x:chat' }] },
        { hooks: [{ type: 'command', command: 'node /someone/else/hook.js' }] },
      ],
    },
  }))

  const claudeTmux = createRequire(import.meta.url)('../src/runtime/harness/claude-tmux.js')
  await claudeTmux.installHooks(dir, 'golem-x:chat', '/state', '')

  const stop = JSON.parse(fs.readFileSync(settings, 'utf8')).hooks.Stop
  const ours = stop.filter((m) => m.hooks.some((h) => h.command.includes('turnend-hook.js')))
  assert.equal(ours.length, 1)
  assert.match(ours[0].hooks[0].command, /golem-x:chat/)
  assert.ok(stop.some((m) => m.hooks.some((h) => h.command === 'node /someone/else/hook.js')), 'other hooks survive')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a hook script in the pnpm store is installed by the project link, which survives an upgrade', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'golem-pnpm-'))
  const store = path.join(root, 'node_modules', '.pnpm', 'golem-kit@1.0.0', 'node_modules', 'golem-kit')
  fs.mkdirSync(path.join(store, 'harness'), { recursive: true })
  fs.writeFileSync(path.join(store, 'harness', 'turnend-hook.js'), '')
  const session = createRequire(import.meta.url)('../src/runtime/harness/tmux-session.js')
  const inStore = path.join(store, 'harness', 'turnend-hook.js')

  // No project link (or one to another copy): the store path is all there is.
  assert.equal(session.upgradePath(inStore), inStore)
  fs.symlinkSync(path.join('.pnpm', 'golem-kit@1.0.0', 'node_modules', 'golem-kit'), path.join(root, 'node_modules', 'golem-kit'))
  assert.equal(session.upgradePath(inStore), path.join(root, 'node_modules', 'golem-kit', 'harness', 'turnend-hook.js'))
  // A path outside any pnpm store is left alone.
  assert.equal(session.upgradePath('/opt/golem/src/hook.js'), '/opt/golem/src/hook.js')
  fs.rmSync(root, { recursive: true, force: true })
})

test('the turn-end hook keys its file by the window it actually ran in, not the one baked in at install', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'golem-turnend-'))
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  // A stand-in tmux that answers for the ACTIVE window unless the caller targets a pane,
  // which is what the real one does and what sent the builder's turn ends to the chat's file.
  fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/sh\ncase "$*" in *-t*%9*) echo "s:w" ;; *) echo "s:active" ;; esac\n')
  fs.chmodSync(path.join(bin, 'tmux'), 0o755)
  const hook = new URL('../src/runtime/harness/turnend-hook.js', import.meta.url).pathname

  const run = (key, env) =>
    execFileSync(process.execPath, [hook, dir, key], { input: '{}', env: { ...process.env, ...env } })

  run('s:builder', { TMUX: '/tmp/fake,1,0', TMUX_PANE: '%9', PATH: `${bin}:${process.env.PATH}` })
  assert.ok(fs.existsSync(path.join(dir, 's:w.turnend.jsonl')), 'the hook keys by its OWN pane, not the active window')
  assert.ok(!fs.existsSync(path.join(dir, 's:active.turnend.jsonl')))

  const noTmux = { ...process.env }
  delete noTmux.TMUX
  execFileSync(process.execPath, [hook, dir, 's:builder'], { input: '{}', env: noTmux })
  assert.ok(fs.existsSync(path.join(dir, 's:builder.turnend.jsonl')), 'no tmux: the argv key stands')

  run('plain-session', { TMUX: '/tmp/fake,1,0', TMUX_PANE: '%9', PATH: `${bin}:${process.env.PATH}` })
  assert.ok(fs.existsSync(path.join(dir, 'plain-session.turnend.jsonl')), 'session-granular keys are left alone')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a dead agent whose transcript is gone starts a fresh conversation with the charter, under a new resume id (MNC-315)', async () => {
  fake.reset()
  const cwd = '/tmp/my.app'
  const backend = (ref) => new TmuxBackend(cwd, 'claude', ref, { harness: fake, api: 'http://127.0.0.1:1', window: 'builder' })
  const first = new Session('claude', backend(), 'abc', true)
  await first.start()
  await first.send('remember this')
  const stale = first.snapshot().harness
  await first.shutdown() // agent dead, ref kept
  fake.dropTranscript(stale.resumeId) // claude's 30-day cleanup

  const restored = Session.restore(first.snapshot(), backend(stale))
  await restored.send('hello again')
  const ref = restored.snapshot().harness
  assert.notEqual(ref.resumeId, stale.resumeId, 'the new id is stored')
  assert.equal(ref.window, 'builder')
  assert.deepEqual(fake.transcript(ref), [builderInstructions(cwd), 'hello again'], 'fresh launch with the charter')
})

test('claude: resumable needs the transcript on disk; resuming a deleted one fails fast (MNC-315)', async () => {
  const claude = createRequire(import.meta.url)('../src/runtime/harness/claude-tmux.js')
  const projectsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'golem-projects-'))
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'golem-state-'))
  const ref = { harness: 'claude', session: 'golem-x', window: 'builder', cwd: '/home/ai/my.app', resumeId: 'de7656cc' }
  assert.equal(await claude.resumable(ref, { projectsDir, stateDir }), false)
  fs.mkdirSync(path.join(projectsDir, '-home-ai-my-app'))
  fs.writeFileSync(path.join(projectsDir, '-home-ai-my-app', 'de7656cc.jsonl'), '{}\n')
  assert.equal(await claude.resumable(ref, { projectsDir, stateDir }), true)
  assert.match('No conversation found with session ID: de7656cc', claude.SETTLE.fatalRe)
  fs.rmSync(projectsDir, { recursive: true, force: true })
  fs.rmSync(stateDir, { recursive: true, force: true })
})

test('claude: CLAUDE_CONFIG_DIR rides the launch line and moves transcripts and styles with it (MNC-320)', async (t) => {
  const claude = createRequire(import.meta.url)('../src/runtime/harness/claude-tmux.js')
  const saved = process.env.CLAUDE_CONFIG_DIR
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'golem-claude-home-'))
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'golem-state-'))
  t.after(() => {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(stateDir, { recursive: true, force: true })
  })
  delete process.env.CLAUDE_CONFIG_DIR
  assert.equal(claude.launchEnv({ env: { GOLEM_SESSION: 's1' } }), "GOLEM_SESSION='s1' ", 'unset: the launch line is as before')
  process.env.CLAUDE_CONFIG_DIR = home
  assert.equal(claude.launchEnv({ env: { GOLEM_SESSION: 's1' } }), `CLAUDE_CONFIG_DIR='${home}' GOLEM_SESSION='s1' `)
  const ref = { harness: 'claude', session: 'golem-x', window: 'builder', cwd: '/home/ai/my.app', resumeId: 'de7656cc' }
  assert.equal(await claude.resumable(ref, { stateDir }), false)
  fs.mkdirSync(path.join(home, 'projects', '-home-ai-my-app'), { recursive: true })
  fs.writeFileSync(path.join(home, 'projects', '-home-ai-my-app', 'de7656cc.jsonl'), '{}\n')
  assert.equal(await claude.resumable(ref, { stateDir }), true, 'the transcript is read from the config dir')
  fs.mkdirSync(path.join(home, 'output-styles'))
  fs.writeFileSync(path.join(home, 'output-styles', 'terse.md'), '---\nname: Terse\n---\nBe brief.\n')
  assert.ok(claude.outputStyles({}).some((style) => style.value === 'Terse'), 'user output styles come from the config dir')
})

test('an agent whose terminal died comes back on its next message, with its memory, and says so in the chat (MNC-331)', async () => {
  fake.reset()
  const session = new Session('claude', new TmuxBackend('/tmp/my.app', 'claude', undefined, { harness: fake, api: 'http://127.0.0.1:1', window: 'chat' }), 'abc', false)
  await session.start()
  await session.send('remember 42')
  const ref = session.snapshot().harness
  fake.kill(ref) // the machine rebooted under a live conversation
  assert.equal(await session.checkedStatus(), 'stopped', 'a dead pane does not read ready')

  await session.send('what number?')
  assert.deepEqual(fake.transcript(ref).slice(-2), ['remember 42', 'what number?'], 'resumed, not respawned')
  assert.equal(await fake.alive(ref), true)
  assert.equal(await session.checkedStatus(), 'ready')
  assert.ok(session.history.some((event) => event.type === 'message' && /assistant's terminal had stopped, so I brought it back/.test(event.text)))
})

test('a pane that dies under the typing is brought back once and typed again; a second failure is an error (MNC-331)', async () => {
  fake.reset()
  let dying = 1
  const harness = { ...fake, send: async (ref, text) => { if (dying-- > 0) fake.kill(ref); return fake.send(ref, text) } }
  const session = new Session('claude', new TmuxBackend('/tmp/my.app', 'claude', undefined, { harness, api: 'http://127.0.0.1:1', window: 'builder' }), 'abc', true)
  await session.start()
  await session.send('hello')
  assert.equal(fake.transcript(session.snapshot().harness).at(-1), 'hello')

  dying = 2
  await assert.rejects(session.send('again'), /not alive/)
})

test('the Terminal popup brings a dead pane back before it opens it (MNC-331)', async () => {
  fake.reset()
  const backend = new TmuxBackend('/tmp/my.app', 'claude', undefined, { harness: fake, api: 'http://127.0.0.1:1', window: 'builder' })
  const session = new Session('claude', backend, 'abc', true)
  await session.start()
  const ref = session.snapshot().harness
  fake.kill(ref)
  const frames = []
  const handle = await backend.pane().open((frame) => frames.push(frame))
  handle.close()
  assert.equal(await fake.alive(ref), true)
  assert.match(frames[0], /fake pane/)

  // After a restart nothing is started yet: waking the conversation resumes it the way a message would.
  await session.dispose()
  fake.kill(ref)
  const restored = Session.restore(session.snapshot(), new TmuxBackend('/tmp/my.app', 'claude', ref, { harness: fake, window: 'builder' }))
  assert.equal(await restored.checkedStatus(), 'stopped')
  await restored.wake()
  assert.equal(await fake.alive(ref), true)
  assert.equal(restored.status, 'ready')
})
