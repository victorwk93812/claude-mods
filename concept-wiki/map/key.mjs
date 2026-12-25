// The one lasting key that signs a browser in to this user's maps.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

const base = process.env.XDG_STATE_HOME ?? ''
const folder = join(isAbsolute(base) ? base : join(homedir(), '.local', 'state'), 'concept-wiki')
const path = join(folder, 'key')

/** The key as it stands on disk now; '' when there is none to use. */
export async function readKey() {
  const held = await readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  return /^[\w-]{43}$/.test(held) ? held : ''
}

// Whole before it has its name, so nobody reads half a key.
async function place(putInPlace) {
  await mkdir(folder, { recursive: true, mode: 0o700 })
  await chmod(folder, 0o700)
  const draft = join(folder, `.${randomBytes(8).toString('hex')}`)
  try {
    await writeFile(draft, randomBytes(32).toString('base64url'), { mode: 0o600, flag: 'wx' })
    await putInPlace(draft)
  } finally {
    await rm(draft, { force: true })
  }
}

export const resetKey = () => place(draft => rename(draft, path))

/** The key, made first when there is none. Sessions starting at once agree on one. */
export async function ensureKey() {
  const held = await readKey()
  if (held) {
    await chmod(folder, 0o700)
    await chmod(path, 0o600)
    return held
  }
  await place(draft =>
    link(draft, path).catch(error => {
      if (error.code !== 'EEXIST') throw error
    }),
  )
  // What is there may be no key at all: a file cut short, say.
  if (!(await readKey())) await resetKey()
  return readKey()
}

export function isSame(given, wanted) {
  const a = Buffer.from(String(given ?? ''))
  const b = Buffer.from(wanted)
  return b.length > 0 && a.length === b.length && timingSafeEqual(a, b)
}

/** Shows knowledge of the key without sending it, for one port and one challenge. */
export const proofOf = (key, what, port, challenge) =>
  createHmac('sha256', key).update(JSON.stringify([what, port, challenge])).digest('base64url')
