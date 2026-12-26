// Deleting the concept that is open: it asks once, and can be undone right after.
let isRemoving = false
// The last one deleted here: { place, id, title, stamp }.
let removed = null

/** What goes with a concept, as lossOf in hooks/graph.ts has it. */
function lossOf(id) {
  const { questions, parent } = nodes.get(id).data
  const under = family().childrenOf.get(id).length
  const lost = !questions ? 'No question was asked in it.'
    : questions === 1 ? 'Its question and the answer go with it.' : `Its ${questions} questions and their answers go with it.`
  const above = parent !== id && nodes.get(parent)?.data.title
  const kept = under ? ` The ${under === 1 ? 'concept' : `${under} concepts`} under it ${under === 1 ? 'stays' : 'stay'}${above ? `, under ${above}` : ''}.` : ''
  return lost + kept
}

function closeSure() {
  $('sure').close()
  setText($('sureState'), '')
}

function showRemoved(text) {
  $('removed').hidden = !text
  setText($('removedText'), text)
}
function dropRemoved() {
  removed = null
  showRemoved('')
}

$('remove').addEventListener('click', () => {
  setText($('sureTitle'), `Delete ${nodes.get(shown).data.title}?`)
  setText($('sureText'), lossOf(shown))
  setText($('sureState'), '')
  $('sure').showModal()
  $('keepIt').focus()
})
$('keepIt').addEventListener('click', closeSure)
$('removeIt').addEventListener('click', async () => {
  if (isRemoving || !nodes.has(shown)) return
  const id = shown, from = place, { title } = nodes.get(id).data
  isRemoving = true
  $('removeIt').disabled = true
  setText($('sureState'), 'Deleting…')
  const { reply, failed } = await call(`/remove?place=${from}&id=${encodeURIComponent(id)}`, undefined, 'POST')
  const { stamp } = (reply && (await reply.json().catch(() => null))) ?? {}
  isRemoving = $('removeIt').disabled = false
  // The page has moved on to another project, and this belongs to the last one.
  if (place !== from) return
  if (!stamp) {
    setText($('sureState'), failed ?? LOST)
    return load()
  }
  removed = { place: from, id, title, stamp }
  if (shown === id) leaveConcept()
  showRemoved(`Deleted ${title}`)
  $('undo').focus()
  load()
})

$('undo').addEventListener('click', async () => {
  if (!removed || isRemoving) return
  const { place: from, id, stamp } = removed
  isRemoving = $('undo').disabled = true
  const { failed } = await call(`/restore?place=${from}&id=${encodeURIComponent(id)}`, { stamp })
  isRemoving = $('undo').disabled = false
  if (place !== from) return
  if (failed) return showRemoved(failed)
  dropRemoved()
  await load()
  if (place === from) openChat(id)
})
$('dismiss').addEventListener('click', dropRemoved)
