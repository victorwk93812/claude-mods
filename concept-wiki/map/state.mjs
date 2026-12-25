// The folder that holds what this user's maps share, and how a file gets into it.
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

const base = process.env.XDG_STATE_HOME ?? ''
/** What `XDG_STATE_HOME` is set to, when that counts. */
export const stateHome = isAbsolute(base) ? base : ''
export const folder = join(stateHome || join(homedir(), '.local', 'state'), 'concept-wiki')

/** Has `putInPlace` name a file that holds `text`: whole before it has its name, so nobody reads half of it. */
export async function putWhole(text, putInPlace) {
  await mkdir(folder, { recursive: true, mode: 0o700 })
  await chmod(folder, 0o700)
  const draft = join(folder, `.${randomBytes(8).toString('hex')}`)
  try {
    await writeFile(draft, text, { mode: 0o600, flag: 'wx' })
    await putInPlace(draft)
  } finally {
    await rm(draft, { force: true })
  }
}
