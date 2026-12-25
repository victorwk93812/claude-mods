// The list of projects.
const FIRST = 'No projects yet. Open Claude Code in a project and run /concepts map. The project is then listed here, and New concept makes its first one.'

// The projects, the list as it was last drawn, and whether hidden ones are in it.
let projects = [], listed = '', isAllShown = false

function drawList(found) {
  projects = found
  say('')
  $('list').hidden = false
  const hidden = projects.filter(one => one.isHidden).length
  const shown = projects.filter(one => isAllShown || !one.isHidden)
  // Looked at every few seconds: drawn anew only when it reads differently.
  const now = JSON.stringify([hidden, isAllShown, shown.map(one => (one.isOnline ? { ...one, seen: 0 } : one))])
  if (now === listed) return
  listed = now
  $('none').textContent = !projects.length ? FIRST : shown.length ? '' : 'All your projects are hidden.'
  $('hiding').hidden = !projects.some(one => one.canHide)
  $('more').hidden = !hidden
  $('more').textContent = isAllShown ? 'Leave out hidden projects' : `Show ${plural(hidden, 'hidden project')}`
  $('more').setAttribute('aria-expanded', isAllShown)
  const held = document.activeElement?.id
  $('projects').replaceChildren(...shown.map(rowOf))
  if (/^(open|hide)-/.test(held)) ($(held) ?? $('listTitle')).focus()
}

function rowOf(one) {
  const row = element('li', one.isHidden ? 'is-hidden' : '')
  const open = button('open', '', () => { location.hash = one.place })
  open.id = `open-${one.place}`
  open.append(element('span', 'name', one.name))
  if (one.where) open.append(element('span', 'where', one.where))
  const seen = one.seen ? `, last seen ${new Date(one.seen).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : ''
  const counts = element('span', 'counts')
  counts.append(...countsIn(one.counts), one.isHidden ? ' · hidden' : '')
  open.append(one.isOnline ? element('span', 'state is-online', '● Online') : element('span', 'state', `○ Offline${seen}`), counts)
  row.append(open)
  if (!one.canHide) return row
  const hide = button('hide quiet', one.isHidden ? 'Show' : 'Hide', async () => {
    const { failed } = await call(`/hide?place=${one.place}`, { isHidden: !one.isHidden })
    if (failed) say(failed, true)
    else if (!one.isHidden) say(`Hidden: ${one.name}. Its concepts are not deleted.`, true)
    if (!place) load()
  })
  hide.id = `hide-${one.place}`
  hide.setAttribute('aria-label', `${one.isHidden ? 'Show' : 'Hide'} ${one.name}${one.where && `, ${one.where}`}`)
  row.append(hide)
  return row
}

function countsIn(counts) {
  if (!counts) return ["Its concepts can't be read just now"]
  const { concepts, due, unclear } = counts
  return [
    concepts ? plural(concepts, 'concept') : 'No concepts yet',
    ...(due ? [' · ', element('span', 'is-due', `${due} due for review`)] : []),
    ...(unclear ? [' · ', element('span', 'is-unclear', `${unclear} still unclear`)] : []),
  ]
}

$('more').addEventListener('click', () => {
  isAllShown = !isAllShown
  load()
})
