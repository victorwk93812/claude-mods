// What this copy of the map is, and which others it can talk to.
import { readFile } from 'node:fs/promises'

/** Raised when a hub and a member of two versions would no longer understand each other. */
export const PROTOCOL = 1

/** What this copy's sessions do when the page asks, besides answering. The page shows no button for the rest. */
export const ABLE = ['stop', 'unclear']

export const { version } = JSON.parse(await readFile(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8'))
