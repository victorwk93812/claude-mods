// The person's projects on this machine. Only the hub reads and writes the file,
// and folders get into it over the control socket alone.
import { createHash } from 'node:crypto'
import { readFile, rename } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'

import { hasConcepts, number, text } from './concepts.mjs'
import { safeName } from './control.mjs'
import { folder as stateFolder, putWhole } from './state.mjs'

const STALE_MS = 60_000

/** Stands for a project's folder wherever the page can see it. */
export const placeOf = folder => createHash('sha256').update(folder).digest('base64url').slice(0, 16)
const nameOf = folder => basename(folder) || folder
export const isFolder = value =>
  typeof value === 'string' && value.length < 4096 && !value.includes('\0') && isAbsolute(value) && resolve(value) === value

/** A project that is on the page only because a session is open in it. */
export const unlisted = folder => ({ folder, name: nameOf(folder), seen: 0, isHidden: false, place: placeOf(folder) })

/** Projects as a list to work on; `load` and `save` say where it is kept. */
function listed(load, save) {
  let queue = Promise.resolve()
  const inTurn = work => {
    const done = queue.then(work)
    queue = done.catch(() => undefined)
    return done
  }
  const all = async () => (await load()).map(one => ({ ...one, place: placeOf(one.folder) }))
  return {
    all: () => inTurn(all),

    /** The project at a place, whether hidden or not, while its concepts are there. */
    async find(place) {
      const found = (await inTurn(all)).find(one => one.place === place)
      return found && (await hasConcepts(found.folder)) ? found : undefined
    },

    /** Notes that these were seen now. One with no concepts yet is left out until it has some. */
    note: (folders, isFresh = false) =>
      inTurn(async () => {
        const held = await load()
        const now = Date.now()
        let isChanged = false
        for (const folder of new Set(folders)) {
          const known = held.find(one => one.folder === folder)
          if (known ? !isFresh && now - known.seen < STALE_MS : !(await hasConcepts(folder))) continue
          if (known) known.seen = now
          else held.push({ folder, name: nameOf(folder), seen: now, isHidden: false })
          isChanged = true
        }
        if (isChanged) await save(held)
      }),

    /** Hides a project or brings it back. False when there is none at that place. */
    hide: (place, isHidden) =>
      inTurn(async () => {
        const held = await load()
        const found = held.find(one => placeOf(one.folder) === place)
        if (!found) return false
        found.isHidden = isHidden
        await save(held)
        return true
      }),
  }
}

function cleaned(raw) {
  if (!Array.isArray(raw?.projects)) throw new Error('no list of projects')
  const kept = new Map()
  for (const one of raw.projects) {
    if (!isFolder(one?.folder)) continue
    kept.set(one.folder, { folder: one.folder, name: text(one.name) || nameOf(one.folder), seen: number(one.seen), isHidden: one.isHidden === true })
  }
  return [...kept.values()]
}

export function projectsFile(machine) {
  const base = join(stateFolder, `projects-${safeName(machine)}`)
  const path = `${base}.json`
  async function load() {
    const raw = await readFile(path, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '{"projects":[]}'
      throw error
    })
    try {
      return cleaned(JSON.parse(raw))
    } catch {
      // Kept for the person to look at. Projects come back as sessions join.
      await rename(path, `${base}.broken-${Date.now()}.json`)
      return []
    }
  }
  const save = projects =>
    putWhole(`${JSON.stringify({ version: 1, projects }, null, 2)}\n`, draft => rename(draft, path))
  return listed(load, save)
}

/** For a hub that serves its own session alone, and leaves the file to others. */
export function oneProject() {
  let held = []
  return listed(async () => held, async projects => { held = projects })
}

/** For each folder that shares its name with another, as much of its path as tells them apart. */
export function tellApart(folders) {
  const tail = (folder, size) => folder.split('/').slice(-size).join('/')
  return folders.map(folder => {
    const twins = folders.filter(one => one !== folder && nameOf(one) === nameOf(folder))
    if (!twins.length) return ''
    let size = 2
    while (tail(folder, size) !== folder && twins.some(one => tail(one, size) === tail(folder, size))) size++
    return tail(folder, size)
  })
}
