// What is shown: the list, a project or one concept in it, as the address has it.
const UNLISTED = "That project isn't listed here."
let last = '', loads = 0
// Whether the project shown was missing a moment ago, and still is.
let missing = 0, isGone = false
function forgive() {
  clearTimeout(missing)
  missing = 0
  isGone = false
}

// The project and concept shown are the address's #part, so the browser's own Back
// and a bookmark work: #<place> or #<place>/<id>.
function route() {
  const [, place = '', id = ''] = /^#([\w-]{16})(?:\/(.*))?$/.exec(location.hash) ?? []
  try { return { place, id: decodeURIComponent(id) } } catch { return { place, id: '' } }
}

// The map, or the outline, which is easier to use on a phone.
const viewNow = () => kept('view') || (isNarrow() ? 'outline' : 'map')
const isMapShown = () => !!nodes.size && viewNow() === 'map'
function showView() {
  const view = viewNow()
  // Which project it is has yet to be heard, or it has something in it.
  const isEmpty = last === '[]'
  document.body.classList.toggle('is-empty', isEmpty)
  $('empty').hidden = !isEmpty
  $('ground').hidden = isEmpty || view !== 'map'
  $('outline').hidden = isEmpty || view !== 'outline'
  $('asMap').setAttribute('aria-pressed', view === 'map')
  $('asOutline').setAttribute('aria-pressed', view === 'outline')
  setText($('backTo'), view === 'map' ? 'Map' : 'Outline')
  drawMap()
  drawOutline()
}
for (const [id, view] of [['asMap', 'map'], ['asOutline', 'outline']]) {
  $(id).addEventListener('click', () => {
    keep('view', view)
    showView()
    refit()
  })
}

/** Without a key nothing of a project stays on the page, or in this browser. */
function lock() {
  $('gate').hidden = false
  $('spent').hidden = !isSpent
  $('unsigned').hidden = isSpent
  if (location.hash) history.replaceState(null, '', location.pathname)
  move('')
  if ($('finder').open) $('finder').close()
  $('projects').replaceChildren()
  $('hits').replaceChildren()
  projects = []
  listed = ''
  forgetAll()
}

/** Goes to another project, or the list, and drops all of the last one. */
function move(to) {
  place = to
  run = last = ''
  can = []
  noticeUntil = 0
  forgive()
  nodes = new Map()
  clearMap()
  clearOutline()
  loadFolds()
  for (const id of ['project', 'status', 'said']) $(id).textContent = ''
  $('list').hidden = to !== ''
  $('top').hidden = $('stage').hidden = to === ''
  closeNew()
  dropRemoved()
  showView()
  showChat()
}

async function load() {
  const turn = ++loads
  key ||= storedKey()
  if (!key && once) {
    await spend()
    if (turn !== loads) return
  }
  if (!key) return lock()
  const to = route().place
  if (to !== place) move(to)
  const { reply, failed, status } = await call(to ? `/data?place=${to}` : '/projects')
  const raw = reply && (await reply.text().catch(() => ''))
  if (turn !== loads) return
  if (!raw) {
    if (status !== 404 || !to) {
      if (to) showStatus('○ Not connected')
      // A concept that is open says it too, in its own place.
      return say(shown ? '' : failed ?? LOST)
    }
    // A bookmark of a project that is gone, or one that went while it was open. That
    // one gets a moment: when another session takes over, its own has yet to join.
    const name = $('project').textContent
    if (name && !isGone) {
      missing ||= setTimeout(() => {
        isGone = true
        load()
      }, 1500)
      return
    }
    history.replaceState(null, '', location.pathname)
    move('')
    say(name ? `${name} is no longer listed. Its session closed before it had a concept, or its folder is gone.` : UNLISTED, true)
    return load()
  }
  $('gate').hidden = true
  forgive()
  if (to) drawProject(raw)
  else drawList(JSON.parse(raw).projects)
}

function showStatus(text, isOnline = false) {
  setText($('status'), text)
  $('status').classList.toggle('is-online', isOnline)
}
/** Notes which session answers for the project, and what it can do. */
function setRun(now, able) {
  run = now
  can = Array.isArray(able) ? able : []
  showStatus(run ? '● Online' : '○ Offline', !!run)
  document.body.classList.toggle('is-offline', !!place && !run)
  setButtons()
}

function drawProject(raw) {
  const now = JSON.parse(raw)
  const wasOnline = !!run
  setText($('project'), now.project)
  setRun(now.run, now.can)
  say(!run ? 'Open Claude Code in this project to ask.' : now.nodes.length ? '' : 'No concepts yet. Ask about one in your session, or press New concept.')
  const drawnNow = JSON.stringify(now.nodes)
  if (drawnNow === last) {
    // Terms with no concept can be pressed only while somebody could make one.
    if (wasOnline !== !!run) showChat()
    return
  }
  last = drawnNow
  const gone = nodes.get(shown)?.data
  nodes = new Map(now.nodes.map(data => [data.id, { data, x: nodes.get(data.id)?.x, y: nodes.get(data.id)?.y }]))
  showView()
  if (gone && !nodes.has(gone.id) && route().id === gone.id) {
    leaveConcept()
    // Not by this page, which says it with a way back.
    if (!isRemoving) say(`${gone.title} was deleted.`, true)
  } else showChat()
}

$('home').addEventListener('click', () => { location.hash = '' })
addEventListener('hashchange', () => {
  const from = place
  if (!takeKey() && route().place === place) return showChat()
  load()
  // What had the focus is no longer on the page.
  if (place && place !== from) $('home').focus()
  else if (from && !place) ($(`open-${from}`) ?? $('listTitle')).focus()
})
addEventListener('keydown', e => {
  const isTyping = /^(INPUT|TEXTAREA)$/.test(e.target?.tagName)
  if ((e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey) && !e.altKey) || (e.key === '/' && !isTyping && !e.ctrlKey && !e.metaKey)) {
    if (!$('gate').hidden) return
    e.preventDefault()
    openFind()
  } else if (e.key === 'Escape' && shown && !$('finder').open && !$('new').open && !$('sure').open) {
    if (isTyping) e.target.blur()
    else location.hash = place
  }
})
addEventListener('resize', () => {
  if (!place) return
  showView()
  cover()
  refit()
})
$('seek').querySelector('kbd').textContent = /Mac|iP/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'

takeKey()
load()
setInterval(load, 4000)
