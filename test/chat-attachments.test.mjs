import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { startDevServer } from '../src/dev-server.ts'
import { withAttachments } from '../src/runtime/attachments.ts'

test('an attached screenshot is uploaded to the conversation and its path reaches the agent, even with no text', { timeout: 30000 }, async () => {
  const sent = []
  const server = await startDevServer(3231, () => ({ async start() {}, async send(text) { sent.push(text) }, async shutdown() {} }), mkdtempSync(join(tmpdir(), 'golem-state-')))
  const base = 'http://127.0.0.1:3231'
  const post = (session, message) => fetch(`${base}/api/sessions/${session}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(message) })
  try {
    const { id } = await (await fetch(`${base}/api/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ backend: 'codex' }) })).json()
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    const upload = await fetch(`${base}/api/sessions/${id}/attachments?name=${encodeURIComponent('tela da questão.png')}`, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: png })
    assert.equal(upload.status, 201)
    const ref = await upload.json()
    assert.match(ref.id, /^[0-9a-f-]{36}\.png$/)
    assert.equal(ref.size, png.length)

    const served = await fetch(`${base}/api/sessions/${id}/attachments/${ref.id}`)
    assert.equal(served.headers.get('content-security-policy'), 'sandbox')
    assert.equal(served.headers.get('content-type'), 'image/png')
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), png)

    assert.equal((await post(id, { text: '   ', clientMessageId: 'blank' })).status, 400)
    assert.equal((await post(id, { text: '', clientMessageId: 'ghost', attachments: [{ id: '00000000-0000-0000-0000-000000000000.png', name: 'x.png' }] })).status, 400)
    assert.equal((await post(id, { text: '', clientMessageId: 'escape', attachments: [{ id: '../../conversations.json', name: 'x' }] })).status, 400)
    // A chip a page staged without uploading (golem-ui's placeholder paperclip) says what to do.
    const stale = await post(id, { text: 'olha', clientMessageId: 'stale', attachments: [{ id: 'att-1765130000000-0', name: 'print.jpg' }] })
    assert.equal(stale.status, 400)
    assert.match((await stale.json()).error, /print\.jpg never reached this conversation: reload the page and attach it again/)

    assert.equal((await post(id, { text: '', clientMessageId: 'shot', attachments: [{ id: ref.id, name: ref.name, size: ref.size }] })).status, 202)
    for (let i = 0; i < 50 && !sent.length; i++) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(sent.length, 1)
    const path = sent[0].match(/: (\/\S+\.png)\]$/)?.[1]
    assert.ok(path, sent[0])
    assert.match(sent[0], /tela da questão\.png/)
    assert.deepEqual(await readFile(path), png)

    // The person's bubble keeps what they typed (nothing) and the chip; the path is only for the agent.
    const history = await (await fetch(`${base}/api/sessions/${id}/history`)).json()
    const user = history.events.find((event) => event.type === 'user')
    assert.equal(user.text, '')
    assert.deepEqual(user.attachments, [{ id: ref.id, name: ref.name, size: ref.size }])
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('withAttachments leaves a plain message alone and lists each file after the text', () => {
  assert.equal(withAttachments('oi', []), 'oi')
  const one = withAttachments('olha isso', [{ name: 'a.png', path: '/x/a.png', size: 2048 }])
  assert.match(one, /^olha isso\n\n\[The person attached a file; open it .*:\n- a\.png \(2 KB\): \/x\/a\.png\]$/)
  assert.match(withAttachments('', [{ name: 'a.png', path: '/x/a.png', size: 10 }]), /no text came with it/)
})
