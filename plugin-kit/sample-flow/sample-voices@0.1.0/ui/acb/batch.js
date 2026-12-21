/* acb-kit part: batch 1.1.0 needs base>=1.0 table>=1.2 ask>=1.0 edit>=1.1 parts.css>=1.3 sha256:06b2db1ba3794481baa4dad2a46012c0b6e56ff7141b09c96ee6cfdf911b7471 */
// What an AI or a calculation proposes for many records: look it through, put right what is wrong, and say OK once.
//
//   const plan = acbUi.batch({
//     label: '見込みの案', verb: '直す',
//     fields: [{ key: 'amount', label: '見込み', kind: 'money', unit: '万円' }, { key: 'due', label: '決まる日', kind: 'date' }],
//     send: p => acb.call('records.act', { recordId: p.id, action: 'set_forecast', args: p.after, expectedVersion: p.version }),
//     load: async () => { … read again …; plan.set(proposals) },
//   })
//   draw(app, plan.el); await load()
//
// A proposal: { id, version, title, before: { amount: … }, after: { amount: … }, why: '理由' }. `id` and `version` are the
// record's own, one proposal for each record. Only those whose values differ are sent.
// fields: what may be put right, written as for `edit` (kind · unit · options · required). One whose required value is
// empty waits: the others go without it, and the button says how many are left.
// send(p): one call for one
// record; give its answer back as it is. p: { id, version, title, before, after, changed: only the values that differ }.
// load(): read the records again and `set`; called after every round, because only the records tell what is so.
// hold: p => p.unclear: these start unticked and wait too, until the person puts them right or ticks them. 「全部入れる」 leaves
// them as they are, none of them stays closed, and one whose proposal (its reason and the rest too) changes later waits again.
// order(p, { state, changes, lacks, held }): a number, smaller is higher: what a person must look at first, such as
// `(p, r) => (r.state === 'refused' ? 0 : p.unclear ? 1 : r.changes ? 2 : 3)`. Without it, what does not change is last.
// The order is made when proposals first come and when what is done is put away; between, no row moves by itself.
// aside: { label: 'はっきりしている物', when: p => !p.unclear }: these stay closed under a button that tells how many. They are
// sent with the rest and all listed in the window; one that is refused, unsure or put right by hand comes out.
// verb: what the button does · columns: your own columns (as in `table`; a row is a proposal) · empty · wrap: false for
// more than about 1,000 rows. plan.el · plan.set(proposals) · plan.busy: a round is under way (`set` waits for `load`).
// One after the other, and no record twice in a round. A refused one does not stop the others; one whose answer never came
// does, and it is sent again only after `load` has shown that it was not done.
// For actions a member may do at once. What needs an approval, or goes outside the company, keeps its own way.
window.acbUi.batch = (() => {
  const { el, draw, own, typing, table, ask, edit } = window.acbUi
  let made = 0
  const plain = v => (v == null || (typeof v === 'string' && !v.trim()) ? null : v)
  /** The value as it is compared, shown and sent: a date is its day. */
  const valueOf = (f, v) => (f.kind === 'date' && typeof v === 'string' ? plain(v.slice(0, 10)) : plain(v))
  const same = (a, b) => JSON.stringify(plain(a)) === JSON.stringify(plain(b))
  const SAID = { sending: '送っています', done: '済みました', asked: '承認をお願いしました', unsure: '届いたか、まだ分かりません' }
  const NAMES = [['done', '済んだ物'], ['asked', '承認をお願いした物'], ['refused', '断られた物'], ['unsure', '届いたか分からない物'], ['waiting', 'まだの物']]

  return function batch(options) {
    const { label, verb, fields, send, load, columns = [], empty = '案はありません。', wrap = true, aside = null, hold = null, order = (p, r) => (r.held ? 0 : r.changes || r.lacks ? 1 : 2) } = options
    if (!label || !verb || !fields?.length || typeof send !== 'function' || typeof load !== 'function') throw new Error('batch: label・verb（ボタンの言葉）・fields・send・load を書いてください')
    const mine = `batch ${++made}`
    const box = own(el('section', { class: 'acb-ui-batch', 'aria-label': label }))
    /** id → { p: the proposal, edits, on: ticked, seen: the person ticked it or put it right, state: waiting | sending | done | asked | refused | unsure, said, sent, hidden, gone: no longer proposed } */
    let rows = new Map()
    let busy = false
    let stop = false
    let progress = ''
    let note = ''
    let round = false
    let reading = false
    let opened = false

    const after = r => Object.fromEntries(fields.map(f => [f.key, valueOf(f, f.key in r.edits ? r.edits[f.key] : r.p.after[f.key])]))
    const differing = r => { const to = after(r); return fields.filter(f => !same(r.p.before[f.key], to[f.key])) }
    const open = r => !r.gone && (r.state === 'waiting' || r.state === 'refused')
    const seen = r => !r.hidden && !(r.gone && r.state === 'waiting')
    /** The first required value that is empty: nobody has decided it yet. */
    const lacking = r => { const to = after(r); return fields.find(f => f.required && to[f.key] === null) }
    const ready = r => open(r) && !lacking(r) && differing(r).length > 0
    /** To be looked at first, and nobody has said it is right. */
    const held = r => !!hold && open(r) && !r.seen && differing(r).length > 0 && !!hold(r.p)
    const taken = r => ready(r) && r.on && !held(r)
    const chosen = () => [...rows.values()].filter(taken)
    const about = r => ({ state: r.state, changes: differing(r).length, lacks: !!lacking(r), held: held(r) })
    const put = r => !!aside && !hold?.(r.p) && !Object.keys(r.edits).length && !lacking(r) && !['refused', 'unsure'].includes(r.state) && !r.said && !!aside.when(r.p)
    const ordered = list => list.map(([id, r]) => ({ id, r, at: order(r.p, about(r)) })).sort((a, b) => a.at - b.at).map(x => [x.id, x.r])
    const count = state => [...rows.values()].filter(r => seen(r) && r.state === state && (state !== 'waiting' || differing(r).length || lacking(r))).length

    /** Nothing more can be done with it here. */
    const over = r => seen(r) && (r.state === 'done' || r.state === 'asked' || r.gone)

    function cellOf(f, r) {
      const id = r.p.id
      const to = after(r)[f.key]
      const from = plain(r.p.before[f.key]) === null || same(r.p.before[f.key], to) ? null : el('span', { key: 'from', class: 'acb-ui-batch-from' }, edit.words(f, r.p.before[f.key]), el('span', { 'aria-hidden': 'true' }, ' → '))
      return el('div', { class: 'acb-ui-batch-value' }, from, !busy && (open(r) || (r.gone && r.state === 'waiting'))
        ? edit({ ...f, id: `${mine} ${id} ${f.key}`, label: `${r.p.title}の${f.label}`, value: to, ...(to === null ? {} : { show: v => edit.words(f, v) }), save: next => {
          // The proposals may have been read again while this field was open.
          const r = rows.get(id)
          if (!open(r) || busy) return 'この案は、もう直せません'
          // Put right by hand: it is meant to be sent, whatever was said of it before.
          Object.assign(r, { edits: { ...r.edits, [f.key]: next }, on: true, seen: true, state: 'waiting', said: '' })
          show()
        } })
        : el('span', { key: 'to' }, edit.words(f, to) || 'なし'))
    }
    const list = table({
      label, wrap, empty, pin: 0,
      columns: [
        { key: 'acb-on', label: '入れる', sort: false, cell: p => {
          const r = rows.get(p.id)
          return el('input', { type: 'checkbox', 'aria-label': `${p.title}を入れる`, checked: taken(r), disabled: busy || !ready(r), onchange: e => { Object.assign(rows.get(p.id), { on: e.target.checked, seen: e.target.checked }); show() } })
        } },
        { key: 'acb-title', label: '名前', value: p => p.title },
        ...fields.map(f => ({ key: f.key, label: f.label, kind: f.kind === 'number' || f.kind === 'money' ? f.kind : null, value: p => after(rows.get(p.id))[f.key], cell: p => cellOf(f, rows.get(p.id)) })),
        { key: 'acb-why', label: '理由', value: p => p.why },
        ...columns,
        { key: 'acb-state', label: '結果', value: p => { const r = rows.get(p.id); return (r.gone && r.state === 'waiting' && '案から外れました') || r.said || SAID[r.state] || (lacking(r) ? `${lacking(r).label}がまだ空です` : held(r) ? '見て、よければ印を入れてください' : differing(r).length ? '' : '変わりません') }, cell: (p, words) => el('span', { 'data-state': rows.get(p.id).state }, words) },
      ],
    })

    function show() {
      const inSight = [...rows.values()].filter(seen)
      const closed = inSight.filter(put)
      // What the round did with them is told by its own name: they are no longer among those to decide.
      const settled = NAMES.slice(0, 2)
      const within = [[aside?.label, closed.filter(r => !settled.some(([s]) => s === r.state)).length], ...settled.map(([s, name]) => [name, closed.filter(r => r.state === s).length])].filter(([, k]) => k).map(([name, k]) => `${name} ${k}件`).join('・')
      list.set(inSight.filter(r => opened || !put(r)).map(r => r.p))
      const n = chosen().length
      const off = [...rows.values()].filter(r => ready(r) && !r.on && !held(r)).length
      const left = [...rows.values()].filter(r => open(r) && (lacking(r) || held(r))).length
      const all = on => () => { for (const r of rows.values()) if (open(r)) r.on = on; show() }
      draw(box,
        el('div', { class: 'acb-row' },
          // One button, so the focus stays; a key still held down from the window does not stop the round.
          el('button', { type: 'button', class: 'acb-button', 'data-primary': !progress, disabled: progress ? stop : busy || !n, onclick: progress ? () => { stop = true; show() } : go, onkeydown: e => { if (e.repeat && e.key === 'Enter') e.preventDefault() } }, progress ? 'ここで止める' : `${n}件を${verb}${left ? `（${left}件はまだ）` : ''}`),
          busy ? null : [
            el('button', { key: 'on', type: 'button', class: 'acb-button', disabled: !off, onclick: all(true) }, '全部入れる'),
            el('button', { key: 'off', type: 'button', class: 'acb-button', disabled: !n, onclick: all(false) }, '全部外す'),
            count('unsure') ? el('button', { key: 'again', type: 'button', class: 'acb-button', onclick: () => { note = ''; void reload() } }, '届いたか確かめる') : null,
            [...rows.values()].some(over) ? el('button', { key: 'tidy', type: 'button', class: 'acb-button', onclick: () => { for (const r of rows.values()) if (over(r)) r.hidden = true; rows = new Map(ordered([...rows])); show() } }, '済んだ物を隠す') : null,
          ],
          off && !busy ? el('span', { key: 'left', class: 'acb-muted' }, `外している物 ${off}件`) : null),
        el('p', { class: 'acb-ui-batch-said', role: 'status' }, progress || (reading && '読み直しています') || (round ? NAMES.map(([s, name]) => [name, count(s)]).filter(([, k]) => k).map(([name, k]) => `${name} ${k}件`).join('・') : '')),
        el('p', { class: 'acb-error', role: 'alert', hidden: !note }, note),
        closed.length ? el('button', { key: 'aside', type: 'button', class: 'acb-button acb-ui-batch-aside', 'aria-expanded': String(opened), onclick: () => { opened = !opened; show() } }, `${within}を${opened ? '閉じる' : '見る'}`) : null,
        list.el)
    }

    /** Everything that will be sent, before and after, in a window; its OK is the one OK. */
    async function go() {
      if (busy) return
      note = ''
      // A field left open holds words that are not in the proposal yet.
      if (typing(list.el)) { note = '打ちかけの所があります。Enter で決めるか、Esc でやめてから押してください。'; show(); return }
      // What is agreed to is what is sent, whatever is drawn again meanwhile.
      const agreed = chosen().map(r => {
        const to = after(r)
        const changed = differing(r)
        return { r, changed, p: structuredClone({ id: r.p.id, version: r.p.version, title: r.p.title, before: r.p.before, after: to, changed: Object.fromEntries(changed.map(f => [f.key, to[f.key]])) }) }
      })
      if (!agreed.length) return
      busy = true
      show()
      let yes = false
      try {
        yes = await ask({ title: `${agreed.length}件を${verb}前の確かめ`, yes: `${agreed.length}件を${verb}` },
          el('ul', { class: 'acb-ui-batch-list', tabindex: '0', 'aria-label': '変わる中身' }, agreed.map(({ p, changed }) => el('li', { key: p.id }, el('strong', {}, p.title),
            changed.map(f => el('div', { key: f.key }, `${f.label}: ${edit.words(f, p.before[f.key]) || 'なし'} → ${edit.words(f, p.after[f.key]) || 'なし'}`))))))
      } finally { if (!yes) { busy = false; show() } }
      if (!yes) return
      // As it was looked at: results come in where the rows stand, though a heading was sorting by them.
      list.keep()
      const stood = new Set(list.rows.map(p => p.id))
      rows = new Map([...list.rows.map(p => [p.id, rows.get(p.id)]), ...[...rows].filter(([id]) => !stood.has(id))])
      stop = false
      round = true
      for (const [i, { r, p }] of agreed.entries()) {
        if (stop) break
        progress = `${agreed.length}件のうち ${i + 1}件目を送っています`
        Object.assign(r, { state: 'sending', said: '' })
        show()
        let answer
        try { answer = await send(p) } catch (error) { console.error(error) }
        r.sent = p
        if (answer?.ok === true) r.state = answer.data?.outcome === 'approval-requested' ? 'asked' : 'done'
        else if (answer?.ok === false && !['OFFLINE', 'FAILED'].includes(answer.error?.code)) Object.assign(r, { state: 'refused', on: false, said: answer.error?.message || 'できませんでした' })
        // No answer: it may have been done all the same. The rest would fare no better.
        else { r.state = 'unsure'; stop = true; note = answer?.error?.message || '答えが返ってきませんでした。' }
      }
      progress = ''
      await reload()
    }

    async function reload() {
      busy = true
      reading = true
      show()
      let late
      // A reading that never ends must not hold the screen for good.
      try { await Promise.race([load(), new Promise((_, no) => { late = setTimeout(no, 60_000, new Error('load: no end in a minute')) })]) } catch (error) {
        console.error(error)
        note = '読み直せませんでした。少し待ってから、もう一度お試しください。'
      } finally { clearTimeout(late); reading = false; busy = false; stop = false }
      show()
    }

    /** What the records say now, onto what is known of the round and what the person put right. */
    function take(r, p) {
      const next = { ...r, p, gone: false, hidden: false, seen: r.seen && same({ ...p, version: 0 }, { ...r.p, version: 0 }) }
      // The same proposal as before the round, or nothing more to do.
      const old = fields.every(f => same(p.after[f.key], r.p.after[f.key]) || same(p.after[f.key], p.before[f.key]))
      const landed = r.sent && fields.every(f => same(p.before[f.key], r.sent.after[f.key]))
      const moved = p.version !== r.p.version
      if (r.state === 'done' || r.state === 'asked') {
        // Read before it was done, or as it was made: the round's result stays. Else it is a new proposal, to be looked at.
        if (r.state === 'asked' || !moved || (landed && old)) return { ...r, gone: false }
        return { p, edits: {}, on: false, state: 'waiting', said: '直した後に、また案が出ました' }
      }
      if (r.state === 'unsure') {
        if (landed && moved) return { ...next, state: 'done' }
        next.state = 'waiting'
      }
      if (moved && fields.some(f => !same(p.before[f.key], r.p.before[f.key]))) return { ...next, on: false, state: 'waiting', said: '元の値が変わりました。見直してから入れてください' }
      return moved && r.state === 'refused' ? { ...next, state: 'waiting', said: '' } : next
    }
    show()

    return {
      el: box,
      get busy() { return busy },
      set(proposals) {
        const ids = new Set(proposals.map(p => String(p?.id ?? '')))
        if (ids.has('') || ids.size !== proposals.length || proposals.some(p => p.version == null || !p.before || !p.after)) throw new Error('batch: 案には、ちがう id・version・before・after が要ります（1つの記録に案は1つ）')
        // Read before the round ended: `load` reads again after it.
        if (busy && !reading) return
        const next = new Map(proposals.map(given => { const p = structuredClone(given); const r = rows.get(p.id); return [p.id, r ? take(r, p) : { p, edits: {}, on: true, state: 'waiting', said: '' }] }))
        // What the round did is still told, and what the person chose holds when the proposal comes back.
        for (const [id, r] of rows) if (!next.has(id)) next.set(id, { ...r, gone: true })
        // Those already here keep their places; new ones come after them.
        rows = new Map([...[...rows.keys()].map(id => [id, next.get(id)]), ...ordered([...next].filter(([id]) => !rows.has(id)))])
        show()
      },
    }
  }
})()
