// Puts the page together from its parts: one response, with everything in it.
import { readFile } from 'node:fs/promises'

// The scripts of the page, in this order. The `.mjs` ones are modules, which the checks
// and this side use as well. The `.js` ones are parts of the page alone, in one scope.
const SCRIPTS = [
  'code.mjs', 'text.mjs', 'page/write.mjs', 'page/arrange.mjs',
  'page/base.js', 'page/wire.js', 'page/list.js', 'page/map.js', 'page/outline.js', 'page/chat.js', 'page/remove.js', 'page/find.js', 'page/main.js',
]

const beside = name => readFile(new URL(name, import.meta.url), 'utf8')
/** A module as part of a script: what it exports has its name there, and the rest is its own. */
function pasted(source, name) {
  if (!name.endsWith('.mjs')) return source
  const names = [...source.matchAll(/^export (?:const|function) (\w+)/gm)].map(([, one]) => one).join(', ')
  return `const { ${names} } = (() => {\n${source.replace(/^import .*\n/gm, '').replace(/^export /gm, '')}\nreturn { ${names} }\n})()`
}

const [markup, style, ...scripts] = await Promise.all(['index.html', 'page/style.css', ...SCRIPTS].map(beside))
const PARTS = { STYLE: style, SCRIPT: scripts.map((source, i) => pasted(source, SCRIPTS[i])).join('\n') }

/** The page, with __NONCE__ where the nonce goes. */
export const page = markup.replace(/\/\* __(STYLE|SCRIPT)__ \*\//g, (_, name) => PARTS[name])

/** What a phone needs to put the page on its home screen. There is nothing of the person's in it. */
export const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="#1f6f69"/><g stroke="#cfe9e3" stroke-width="16" stroke-linecap="round"><path d="M190 200 338 172M190 200l92 146"/></g><circle cx="190" cy="200" r="54" fill="#fff"/><circle cx="342" cy="171" r="34" fill="#cfe9e3"/><circle cx="286" cy="350" r="42" fill="#cfe9e3"/></svg>`
export const manifest = JSON.stringify({
  name: 'Concept map', short_name: 'Concepts', id: '/', start_url: '/', scope: '/', display: 'standalone',
  background_color: '#f6f8f7', theme_color: '#f6f8f7',
  icons: ['any', 'maskable'].map(purpose => ({ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose })),
})
