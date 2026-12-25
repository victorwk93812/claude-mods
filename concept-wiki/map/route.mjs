// Finds the Tailscale route the person set up to the map. It only ever reads.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** The addresses at which a serve configuration hands `/` to this port, as { host, url }. */
export function routesTo(config, port) {
  const target = new RegExp(`^http://(127\\.0\\.0\\.1|localhost):${port}/?$`)
  // A `tailscale serve` left running in a terminal has a configuration of its own.
  const parts = [config, ...Object.values(config?.Foreground ?? {})]
  const isPublic = name => parts.some(part => part?.AllowFunnel?.[name])
  const found = new Map()
  for (const part of parts) {
    for (const [name, web] of Object.entries(part?.Web ?? {})) {
      const [, host, at] = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+):(\d+)$/.exec(name.toLowerCase()) ?? []
      if (!host || isPublic(name) || !target.test(web?.Handlers?.['/']?.Proxy)) continue
      const scheme = part.TCP?.[at]?.HTTP ? 'http' : 'https'
      // Browsers leave a scheme's own port out of Host.
      const shown = at === (scheme === 'http' ? '80' : '443') ? host : `${host}:${at}`
      found.set(shown, { host: shown, url: `${scheme}://${shown}/` })
    }
  }
  return [...found.values()]
}

/** The routes there are now. No Tailscale, or none of its answers: no routes. */
export async function findRoutes(port) {
  try {
    const { stdout } = await run('tailscale', ['serve', 'status', '--json'], { timeout: 2000 })
    return routesTo(JSON.parse(stdout), port)
  } catch {
    return []
  }
}
