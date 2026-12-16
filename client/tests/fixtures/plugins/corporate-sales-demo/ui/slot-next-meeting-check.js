// SLOT (c) — not approved yet: あとで「次の商談に進んだか」を確かめる. An empty placeholder, no logic.
// To remove: delete this file and its <script> line in index.html. Nothing else refers to it.
window.acbSlots = window.acbSlots || {}
window.acbSlots.nextMeetingCheck = function nextMeetingCheckSlot() {
  const el = document.createElement('div')
  el.className = 'slot'
  el.dataset.slot = 'next-meeting-check'
  el.textContent = '（案）あとで、次の商談に進んだかを確かめる'
  return el
}
