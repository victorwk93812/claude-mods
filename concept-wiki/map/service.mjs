// Keeps the page up while no session runs: a hub without a session of its own.
//   node service.mjs run [--port 4747]        until it is stopped
//   node service.mjs install [--port 4747]    as a systemd user unit; again, to update it
//   node service.mjs uninstall
//   node service.mjs status
import { execFile } from 'node:child_process'
import { copyFile, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { callUp } from './channel.mjs'
import { controlSocket, placesIn } from './control.mjs'
import { makeHub } from './hub.mjs'
import { ensureKey } from './key.mjs'
import { projectsFile } from './projects.mjs'
import { folder as stateFolder, stateHome } from './state.mjs'
import { version } from './version.mjs'

const UNIT = 'concept-wiki-map.service'
// Leaves the unit stopped: starting it again would only meet the same one.
const ALREADY = 3
const RETRY_MS = 2000

const config = process.env.XDG_CONFIG_HOME ?? ''
const unitFolder = join(isAbsolute(config) ? config : join(homedir(), '.config'), 'systemd', 'user')
const unitPath = join(unitFolder, UNIT)
const home = join(stateFolder, 'service')
const places = placesIn(stateFolder, hostname())

const print = text => console.log(text)
function stop(why, code = 1) {
  console.error(why)
  process.exit(code)
}

async function run(wanted) {
  if (places.why) stop(`The service needs a socket, and there can be none here: ${places.why}.`)
  const control = controlSocket(places)
  let hub
  process.on('exit', () => {
    hub?.close()
    control.close()
  })
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => process.exit(0))
  const fail = error => stop(error.message)

  let shown
  async function serve() {
    const made = makeHub({
      wanted, control, path: places.browser,
      projects: projectsFile(hostname()),
      onAddress({ local, note }) {
        const line = `Concept map: ${local}${note && ` (${note})`}`
        if (line !== shown) print(line)
        shown = line
      },
      onLost() {
        hub.close()
        hub = undefined
        takeOver().catch(fail)
      },
      onFailure: fail,
    })
    await ensureKey()
    if (!(await control.take(made.onConnection))) return false
    hub = made
    return hub.open(true)
  }

  /** Takes the place from any session that has it, and leaves another service alone. */
  async function takeOver() {
    let isTold = false
    for (let tries = 1; ; tries++) {
      const path = await control.living()
      if (!path) {
        if (await serve()) return
        continue
      }
      const { channel, said } = await callUp(path, { release: true, service: true })
      channel.close()
      if (said?.refused) stop('The service is already running.', ALREADY)
      if (said?.released) continue
      if (said === null && !isTold) {
        isTold = true
        print("A session has the address and doesn't answer. Waiting for it.")
      }
      await sleep(said === null || tries > 20 ? RETRY_MS : 100)
    }
  }
  await takeOver().catch(fail)
}

/** What the hub says of itself, or nothing when there is none that answers. */
async function hubNow() {
  if (places.why) return undefined
  const path = await controlSocket(places).living().catch(() => undefined)
  if (!path) return undefined
  const { channel, said } = await callUp(path, { who: true })
  channel.close()
  return said ? said.hub ?? {} : undefined
}

const systemctl = (...args) =>
  new Promise(resolve => {
    execFile('systemctl', ['--user', ...args], { timeout: 30_000 }, (error, stdout, stderr) =>
      resolve({ isDone: !error, said: `${stdout}${stderr}`.trim() || error?.message || '' }))
  })
const needSystemd = async () => {
  // Asks the manager itself: the command may be there with nothing to talk to.
  const { isDone, said } = await systemctl('show', '--property=Version')
  if (!isDone) {
    stop(`There is no systemd for your user here (${said.split('\n').at(-1)}).\nRun this instead, in a place where it can go on:\n  ${command('run')}`)
  }
}
async function must(...args) {
  const { isDone, said } = await systemctl(...args)
  if (!isDone) stop(`systemctl --user ${args.join(' ')} failed: ${said}`)
}

const inShell = text => (/^[\w./:@+=,-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`)
const command = (what, port) =>
  ['node', inShell(fileURLToPath(import.meta.url)), what, ...(port ? ['--port', port] : [])].join(' ')

/** A word for a unit's file, where `%` starts a name and, after a command's path, `$` a variable. */
function inUnit(text, isArgument) {
  if (/[\p{Cc}]/u.test(text)) stop(`This path can't be named in a unit: ${JSON.stringify(text)}`)
  const safe = text.replace(/[\\"]/g, '\\$&').replaceAll('%', '%%')
  return `"${isArgument ? safe.replaceAll('$', '$$$$') : safe}"`
}
const unitFor = port => `[Unit]
Description=Concept map of your projects, for Claude Code's concept-wiki

[Service]
ExecStart=${inUnit(process.execPath)} ${inUnit(join(home, 'map', 'service.mjs'), true)} run --port ${port}
${stateHome && `Environment=${inUnit(`XDG_STATE_HOME=${stateHome}`)}\n`}Restart=on-failure
RestartSec=5
RestartPreventExitStatus=${ALREADY}
NoNewPrivileges=yes

[Install]
WantedBy=default.target
`

/** Puts this version's files where the unit finds them, whatever becomes of the plugin's folder. */
async function copyFiles() {
  const from = name => fileURLToPath(new URL(name, import.meta.url))
  const draft = `${home}~`
  await rm(draft, { recursive: true, force: true })
  await mkdir(join(draft, 'map', 'page'), { recursive: true, mode: 0o700 })
  await mkdir(join(draft, '.claude-plugin'))
  for (const folder of ['.', 'page']) {
    for (const one of await readdir(from(folder), { withFileTypes: true })) {
      const isPart = one.isFile() && /\.(mjs|js|css|html)$/.test(one.name) && !one.name.endsWith('.check.mjs')
      if (isPart) await copyFile(join(from(folder), one.name), join(draft, 'map', folder, one.name))
    }
  }
  await copyFile(from('../.claude-plugin/plugin.json'), join(draft, '.claude-plugin', 'plugin.json'))
  await rm(home, { recursive: true, force: true })
  await rename(draft, home)
}

async function install(port) {
  if (places.why) stop(`The service needs a socket, and there can be none here: ${places.why}.`)
  await needSystemd()
  // Makes the state folder too, for this user alone.
  await ensureKey()
  await copyFiles()
  await mkdir(unitFolder, { recursive: true })
  await writeFile(`${unitPath}~`, unitFor(port))
  await rename(`${unitPath}~`, unitPath)
  await must('daemon-reload')
  await must('enable', UNIT)
  await must('restart', UNIT)
  print(`Installed version ${version}:\n  ${unitPath}\n  ${home}`)
  let hub
  for (let i = 0; i < 20 && !(hub?.isService && hub.local); i++) {
    await sleep(250)
    hub = await hubNow()
  }
  print(
    hub?.isService && hub.version === version
      ? `It is running, at ${hub.local || `http://127.0.0.1:${port}/`}. The sign-in link is in the Concepts pane, after /concepts map.`
      : `It doesn't answer yet. See: systemctl --user status ${UNIT}`,
  )
  print(`To keep it up while you are logged out: loginctl enable-linger\nTo undo all this: ${inShell(process.execPath)} ${inShell(join(home, 'map', 'service.mjs'))} uninstall`)
}

const isThere = path => readFile(path).then(() => true, () => false)

async function uninstall() {
  const isInstalled = await isThere(unitPath)
  if (isInstalled) {
    // Without systemd there is nothing to stop, and its files still go.
    const { isDone, said } = await systemctl('disable', '--now', UNIT)
    if (!isDone) print(`systemctl could not stop it: ${said}`)
    await rm(unitPath, { force: true })
    await systemctl('daemon-reload')
  }
  await rm(home, { recursive: true, force: true })
  print(isInstalled ? 'The service is removed. Your concepts, the list of projects and the key are as they were.' : 'The service is not installed.')
}

async function status() {
  if (await isThere(unitPath)) print(`Installed, and ${(await systemctl('is-active', UNIT)).said || 'systemd says nothing of it'}: ${unitPath}`)
  else print(`Not installed. To install it: ${command('install')}`)
  const hub = await hubNow()
  if (!hub) print('Nothing serves the page now.')
  else if (hub.isService) print(`The service serves the page, version ${hub.version}, at ${hub.local}`)
  else print(`A session serves the page now (process ${hub.pid}).`)
}

function portFrom(text) {
  const port = Number(text)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) stop('The port has to be a whole number from 1024 to 65535.')
  return port
}

const USAGE = 'Use: node service.mjs run | install | uninstall | status, and --port <number> with the first two.'
let given
try {
  given = parseArgs({ allowPositionals: true, options: { port: { type: 'string', default: '4747' } } })
} catch {
  stop(USAGE)
}
const [what, ...more] = given.positionals
const work = { run, install, uninstall, status }
if (!Object.hasOwn(work, what ?? '') || more.length) stop(USAGE)
await work[what](portFrom(given.values.port))
