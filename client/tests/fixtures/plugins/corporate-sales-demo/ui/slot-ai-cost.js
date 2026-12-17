// SLOT (a) — not approved yet: 「この提案書に AI がかかった費用」. An empty placeholder, no logic.
// To remove: delete this file and its <script> line in index.html. Nothing else refers to it.
window.acbSlots = window.acbSlots || {}
window.acbSlots.aiCost = function aiCostSlot() {
  const el = document.createElement('div')
  el.className = 'slot'
  el.dataset.slot = 'ai-cost'
  el.textContent = '（案）AI にかかった費用をここに出す'
  return el
}
