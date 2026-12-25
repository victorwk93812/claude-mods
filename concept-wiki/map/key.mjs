// The one lasting key that signs a browser in to this user's maps.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, link, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'

import { folder, putWhole } from './state.mjs'

const path = join(folder, 'key')

/** The key as it stands on disk now; '' when there is none to use. */
export async function readKey() {
  const held = await readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  return /^[\w-]{43}$/.test(held) ? held : ''
}

const place = putInPlace => putWhole(randomBytes(32).toString('base64url'), putInPlace)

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
