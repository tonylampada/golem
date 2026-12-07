import { randomUUID } from 'node:crypto'
import { access, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'

/** A screenshot or a PDF, not a video. Past this the upload is refused before it is written. */
export const MAX_ATTACHMENT = 20_000_000

/** What the composer staged and the message carries: golem-ui's `ChatAttachment`. */
export type Attachment = { id: string; name: string; size?: number }

/** An attachment's id is a uuid plus the extension it was uploaded with: never a caller-made path. */
const ATTACHMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9]{1,8})?$/

const EXTENSIONS: Record<string, string> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/heic': '.heic',
  'application/pdf': '.pdf', 'text/plain': '.txt', 'text/markdown': '.md', 'text/csv': '.csv',
}
const TYPES = Object.fromEntries(Object.entries(EXTENSIONS).map(([type, ext]) => [ext, type]))

/**
 * Files a person attaches to a chat message, kept per conversation under the app's state directory.
 * They are the conversation's, not the app's: they never go through the app's `files` store or its
 * `authorize`, and a terminal agent opens them by path the way it opens anything else on disk.
 */
export function chatAttachments(directory: string) {
  const folder = (session: string) => join(directory, session)
  const path = (session: string, id: string) => {
    if (!ATTACHMENT_ID.test(id)) throw new Error(`Unknown attachment ${JSON.stringify(id)}`)
    return join(folder(session), id)
  }
  return {
    async put(session: string, name: string, contentType: string, bytes: Uint8Array) {
      if (!name || name.length > 255 || /[/\\\0]/.test(name)) throw new Error('The file needs a plain name')
      if (!bytes.byteLength) throw new Error(`${name} is empty`)
      if (bytes.byteLength > MAX_ATTACHMENT) throw new Error(`${name} is larger than ${MAX_ATTACHMENT / 1_000_000} MB`)
      // The extension stays on disk: it is how an agent's file reader knows it was handed an image.
      const own = extname(name).toLowerCase()
      const ext = /^\.[a-z0-9]{1,8}$/.test(own) ? own : (EXTENSIONS[contentType.split(';')[0].trim()] ?? '')
      const id = `${randomUUID()}${ext}`
      await mkdir(folder(session), { recursive: true })
      const target = path(session, id)
      await writeFile(`${target}.upload`, bytes)
      await rename(`${target}.upload`, target)
      return { id, name, contentType: TYPES[ext] ?? (contentType || 'application/octet-stream'), size: bytes.byteLength, folder: 'chat', uploadedAt: new Date().toISOString() }
    },
    async read(session: string, id: string) {
      const bytes = await readFile(path(session, id))
      return { bytes, contentType: TYPES[extname(id)] ?? 'application/octet-stream' }
    },
    /** Each attachment's path on disk; rejects naming the first one this conversation does not have. */
    async resolve(session: string, attachments: Attachment[]) {
      return Promise.all(attachments.map(async (attachment) => {
        // A chip a tab made without uploading (a page loaded before uploads existed) names no file here.
        const missing = new Error(`${attachment.name} never reached this conversation: reload the page and attach it again`)
        if (!ATTACHMENT_ID.test(attachment.id)) throw missing
        const file = path(session, attachment.id)
        try { await access(file) } catch { throw missing }
        return { name: attachment.name, path: file, size: (await stat(file)).size }
      }))
    },
  }
}

export type ChatAttachments = ReturnType<typeof chatAttachments>

/** The turn the agent reads: what the person typed, then where each attached file is. */
export function withAttachments(text: string, files: Array<{ name: string; path: string; size: number }>): string {
  if (!files.length) return text
  const list = files.map((file) => `- ${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB): ${file.path}`).join('\n')
  const header = files.length === 1 ? 'The person attached a file' : `The person attached ${files.length} files`
  return `${text.trim() ? `${text}\n\n` : ''}[${header}; open ${files.length === 1 ? 'it' : 'each'} with your file-reading tool before you answer${text.trim() ? '' : ' (no text came with it)'}:\n${list}]`
}
