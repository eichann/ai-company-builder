// 法人営業（見本）: what the screens share. One file per screen in screens/, each registering itself with
// desk.screen({ … }); index.js is the shell around them (the open deal, the stage tabs, what is read and when).
//
// A deal's screen: { id, label, note(deal), the word under its tab (what stands there now)
//                    fields,                the record fields it shows (told to ACB's consultation, by name)
//                    render(deal, ui) }     its content (an element); `ui` is this screen's own view state for this deal
// deal: { record, linked, changes, approvals, approvers, documents, run(step) → { state, events, wait } | null, marks }
window.desk = (() => {
  /** An element (acbParts.el), its children in lists of lists. */
  const el = (tag, attrs, ...children) => window.acbParts.el(tag, attrs, ...children.flat(9))
  const TOKYO = { timeZone: 'Asia/Tokyo' }
  const ICONS = {
    check: 'M4 10.5l4 4 8-9', left: 'M12 4l-6 6 6 6', right: 'M8 4l6 6-6 6', undo: 'M7 5L3 9l4 4M3 9h8a5 5 0 010 10h-1', pen: 'M4 16l1-4 8.5-8.5 3 3L8 15l-4 1z',
    file: 'M5 2.5h7l3 3v12H5zM12 2.5v3h3', spark: 'M10 2l1.8 6.2L18 10l-6.2 1.8L10 18l-1.8-6.2L2 10l6.2-1.8z', clock: 'M10 5.5V10l3 2M10 2.5a7.5 7.5 0 100 15 7.5 7.5 0 000-15z',
    mail: 'M2.5 5h15v10.5h-15zM2.5 5.5L10 11l7.5-5.5', clip: 'M14.5 8.5l-6 6a3 3 0 01-4.2-4.2l6.5-6.5a2 2 0 012.9 2.9l-6.2 6.1a1 1 0 01-1.4-1.4L12 5.6', people: 'M7.5 9a3 3 0 100-6 3 3 0 000 6zM2 16.5c0-3 2.5-5 5.5-5s5.5 2 5.5 5M13 3.4a3 3 0 010 5.2M15 11.8c1.8.7 3 2.400 3 4.700',
    task: 'M4 4h12v12H4zM7 10l2 2 4-4.500', minus: 'M5 10h10', plus: 'M10 5v10M5 10h10', flag: 'M5 17.500V3h9l-1.500 3.500L14 10H5', send: 'M3 10l14-7-4.500 14-3-5.500z', chat: 'M3 4h14v9.500H9L5 17v-3.500H3z',
  }
  const screens = []
  let going = 0
  const queue = []
  const pump = () => { while (going < 4 && queue.length) { going++; const [op, args, done] = queue.shift(); void window.acb.call(op, args).then(r => { going--; done(r); pump() }) } }
  return {
    el, screens,
    screen(def) { screens.push(def) },
    /** One bridge call; at most four at once (the bridge takes eight, and the runs and changes are read beside these). */
    call(op, args) { return new Promise(done => { queue.push([op, args, done]); pump() }) },
    icon(name, label) {
      const NS = 'http://www.w3.org/2000/svg'
      const svg = document.createElementNS(NS, 'svg')
      for (const [k, v] of Object.entries({ viewBox: '0 0 20 20', class: 'icon', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' }) })) svg.setAttribute(k, v)
      const path = document.createElementNS(NS, 'path')
      path.setAttribute('d', ICONS[name])
      svg.append(path)
      return svg
    },
    button(label, onclick, opts) { const o = opts || {}; return el('button', { type: 'button', class: `btn${o.quiet ? ' btn-quiet' : ''}`, 'data-primary': !!o.primary, 'data-key': o.key || false, disabled: !!o.disabled, onclick }, o.icon ? window.desk.icon(o.icon) : null, el('span', {}, label), o.next ? window.desk.icon('right') : null) },
    man: n => (n == null ? '—' : `${(n / 10000).toLocaleString('ja-JP', { maximumFractionDigits: 1 })}万円`),
    yen: n => `${Math.round(n).toLocaleString('ja-JP')} 円`,
    /** 2027-01-09 → 1/9 */
    day: d => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : ''),
    /** A moment → 15:06 and 12/21, in Japan. */
    time: iso => new Date(iso).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', hour12: false, ...TOKYO }),
    date: iso => new Date(iso).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric', ...TOKYO }),
    CONFIDENCE: { a: 'A', b: 'B', c: 'C' },
    STAGES: [['first_talk', '初回の商談'], ['proposal', '提案'], ['quoted', '見積の返事待ち'], ['closing', '最後の詰め']],
    stageLabel: s => (window.desk.STAGES.find(x => x[0] === s) || ['', '—'])[1],
    /** The open question or confirmation of a run (the last one nobody closed). */
    openWait(events) {
      let wait = null
      for (const e of events) {
        if (e.kind === 'ask' || e.kind === 'confirm') wait = e
        if (['answered', 'confirmed', 'cancelled'].includes(e.kind) && wait && wait.waitId === e.waitId) wait = null
        if (e.kind === 'run_done' || e.kind === 'run_failed') wait = null
      }
      return wait
    },
    // Filled by index.js: what the screens may do.
    app: {},
  }
})()
