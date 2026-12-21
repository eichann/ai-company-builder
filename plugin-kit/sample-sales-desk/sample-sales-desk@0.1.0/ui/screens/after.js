// 商談のあと: AI が変えた欄を、前 → 後と、その理由（お客さまの言葉）で見る。値は押してその場で直せて、元にも戻せる。
(() => {
  const { el, icon, button, man, day, time, date, CONFIDENCE, app } = window.desk
  // How each field is shown, typed and read back.
  const FIELDS = {
    confidence: { label: '確度', show: v => CONFIDENCE[v] || '—', options: [['a', 'A'], ['b', 'B'], ['c', 'C']] },
    next_step: { label: '次のアクション', show: v => v || '—', input: '次のアクション', from: v => v || '', to: v => v.trim() || null },
    amount: { label: '金額', show: man, input: '金額（万円）', from: v => String((v || 0) / 10000), to: v => { const n = Number(v.replace(/[,，]/g, '')); return v.trim() !== '' && Number.isFinite(n) && n >= 0 ? Math.round(n * 10000) : null } },
  }
  const ORDER = Object.keys(FIELDS)

  function editor(ui, field, value) {
    const f = FIELDS[field]
    const close = () => { ui.editing = null; app.redraw() }
    const save = v => { if (v === null) { ui.wrong = field; app.redraw(); return } ui.editing = null; ui.wrong = null; if (v === value) app.redraw(); else void app.correct(field, v) }
    if (f.options) return el('div', { class: 'edit' }, el('div', { class: 'edit-options' }, f.options.map(([v, label]) => el('button', { type: 'button', class: 'edit-option', 'aria-pressed': v === value ? 'true' : 'false', onclick: () => save(v) }, label))), button('やめる', close, { quiet: true }))
    const input = el('input', { type: 'text', class: 'edit-input', 'aria-label': f.input, 'data-key': `edit-${field}`, inputmode: field === 'amount' ? 'decimal' : false, size: field === 'amount' ? 6 : 24, oninput: e => { ui.typed = e.target.value }, onkeydown: e => { if (e.isComposing) return; if (e.key === 'Enter') save(f.to(input.value)); if (e.key === 'Escape') close() } })
    input.value = ui.typed ?? f.from(value)
    return el('div', { class: 'edit' }, input, field === 'amount' ? el('span', { class: 'edit-unit' }, '万円') : null, button('直す', () => save(f.to(input.value)), { primary: true }), button('やめる', close, { quiet: true }),
      ui.wrong === field ? el('p', { class: 'edit-wrong' }, field === 'amount' ? '数字で書いてください' : '文を書いてください') : null)
  }

  /** Where the changes were written besides ACB: each place with what stands there and when it got it. */
  function written(deal) {
    const places = new Map()
    for (const c of [...deal.changes].reverse()) for (const o of c.outside) {
      const p = places.get(o.label) || { fields: [], at: '', writing: false }
      if (!p.fields.includes(c.field)) p.fields.push(c.field)
      if (o.at >= p.at) p.at = o.at
      p.writing = p.writing || o.state === 'writing'
      places.set(o.label, p)
    }
    if (!places.size) return null
    const NAMES = { ...Object.fromEntries(Object.entries(FIELDS).map(([k, f]) => [k, f.label])), stage: '段階', next_due: '次のアクションの日' }
    return el('section', { class: 'written' }, el('h2', {}, '書き込んだ先'),
      el('ul', {}, [...places].map(([label, p]) => el('li', { 'data-writing': p.writing }, icon(p.writing ? 'clock' : 'check'),
        el('div', {}, el('b', {}, `${label}${/[A-Za-z]$/.test(label) ? ' ' : ''}${p.writing ? 'に書いています…' : `に書きました ${time(p.at)}`}`), el('small', {}, p.fields.map(k => NAMES[k]).filter(Boolean).join('・')))))),
      button('外での見え方を見る', () => void app.outside(), { quiet: true }))
  }

  /** The values before the one now, oldest first, each with who put it there (nobody named for the first). */
  function trail(f, c, own) {
    const steps = [['', c.before], ...(c.undone || own ? [['AI', c.after]] : [])]
    if (!own) return steps
    return [...steps, ...(c.undone ? [[c.undone.byName, c.before]] : []), ...own.between.map(x => [x.how === 'step' ? 'AI' : x.byName, x.after])]
  }

  /** One field: the AI's change, what the person did about it, and the value now (pressed to correct it in place). */
  function row(deal, ui, field, c) {
    const f = FIELDS[field]
    const value = deal.record.fields[field]
    const last = deal.changes.find(x => x.field === field)
    // What happened to this field after the AI's change, if anything.
    const own = last && last !== c ? { ...last, between: deal.changes.slice(1, deal.changes.indexOf(c)).filter(x => x.field === field && x !== last).reverse() } : null
    const AFTER = { corrected: `${own && own.byName}さんが直しました`, approved: '見積が承認されて変わりました', action: '見積に合わせて変わりました', step: 'お礼のメールを送って変わりました' }
    const state = own ? { tone: 'own', text: `${AFTER[own.how]} ${time(own.at)}` } : c.undone ? { tone: 'back', text: `${f.show(c.before)} に戻しました ${time(c.undone.at)}` } : null
    const edit = () => { ui.editing = field; ui.typed = null; ui.wrong = null; app.redraw(); const i = document.querySelector('.edit-input'); if (i) { i.focus(); i.select() } }
    return el('article', { class: 'change', 'data-field': field, 'data-tone': state ? state.tone : false },
      el('div', { class: 'change-what' },
        el('h3', {}, f.label),
        ui.editing === field ? editor(ui, field, value)
          : el('div', { class: 'values' },
            trail(f, c, own).map(([who, v], i) => [i ? icon('right', 'から') : null, el('span', { class: 'was' }, who ? el('small', {}, who) : null, f.show(v))]), icon('right', 'から'),
            el('button', { type: 'button', class: 'value', title: '押して直す', onclick: edit }, field === 'next_step' && value && !c.undone ? `${day(deal.record.fields.next_due)} までに${value}（${app.person(deal.record.fields.assignee)}）` : f.show(value), icon('pen'))),
        el('div', { class: 'change-state' }, state ? el('span', { class: 'did' }, state.text) : el('span', { class: 'did-ai' }, `AI が直しました ${time(c.at)}`))),
      el('div', { class: 'why' }, own || c.undone ? el('p', { class: 'why-ai' }, `AI が「${f.show(c.after)}」にした理由${c.undone ? `（${c.undone.byName}さんが ${f.show(c.before)} に戻しました）` : ''}`) : null, el('blockquote', {}, `「${c.quote}」`), el('p', {}, c.reason), !state && ui.editing !== field ? button('元に戻す', () => void app.undo(c.id), { quiet: true, icon: 'undo' }) : null))
  }

  const KIND = { meeting: 'people', interaction: 'mail', task: 'task', outbound_message: 'send', decision: 'flag' }
  function side(deal) {
    const f = deal.record.fields
    const facts = [['decision_maker', '決裁者'], ['budget', '予算'], ['scope', '対象の部署'], ['contact', '窓口']]
    return el('aside', { class: 'after-side' }, written(deal),
      el('section', {}, el('h2', {}, 'お客さまのこと'), el('dl', { class: 'facts' }, facts.map(([k, label]) => {
        const note = deal.marks.get(k)
        return el('div', { 'data-marked': !!note }, el('dt', {}, label), el('dd', {}, f[k] || 'まだ分かっていません', note ? [el('span', { class: 'mark-note' }, icon('flag'), note), el('small', { class: 'mark-title' }, deal.marks.title)] : null))
      }))),
      el('section', {}, el('h2', {}, 'つながっている物'), deal.linked.length ? el('ul', { class: 'linked' }, deal.linked.map(x => el('li', {}, el('button', { type: 'button', class: 'linked-row', onclick: () => app.openRecord(x.id) },
        icon(KIND[x.kind] || 'file'), el('span', {}, el('b', {}, x.title), el('small', {}, `${x.kindLabel}・${x.at ? (/T/.test(x.at) ? date(x.at) : `${day(x.at)} まで`) : ''}`)))))) : el('p', { class: 'acb-muted' }, 'まだありません。商談やメールがこの案件につながると、ここに並びます。')))
  }

  window.desk.screen({
    id: 'after', label: '商談のあと', fields: ['confidence', 'next_step', 'amount', 'decision_maker', 'budget'],
    note(deal) { const n = deal.changes.filter(c => c.by === 'ai' && c.sourceId).length; return n ? { text: `${n}か所を反映`, tone: 'done' } : { text: '反映はまだありません' } },
    render(deal, ui) {
      const ai = ORDER.map(k => [k, deal.changes.find(c => c.field === k && c.by === 'ai' && c.sourceId)]).filter(([, c]) => c)
      const source = ai.length ? deal.linked.find(x => x.id === ai[0][1].sourceId) : null
      return el('div', { class: 'after' },
        el('div', { class: 'after-main' },
          ai.length ? [
            el('header', { class: 'after-head' }, el('h2', {}, `AI が ${ai.length} か所を変えました`),
              source ? el('p', {}, el('button', { type: 'button', class: 'link', onclick: () => app.openRecord(source.id) }, source.title), 'の議事録を読んで書いています。違う所は、値を押すとその場で直せます。') : null),
            el('div', { class: 'change-cols', 'aria-hidden': 'true' }, el('span', {}, '変わった所'), el('span', {}, 'その理由')),
            ai.map(([k, c]) => row(deal, ui, k, c))] : el('section', { class: 'blank' }, icon('people'), el('h2', {}, 'まだ、商談のあとの反映がありません'), el('p', {}, 'お客さまとの商談が終わると、AI が議事録を読んで、確度・次のアクション・金額の変わった所をここに並べます。'))),
        side(deal))
    },
  })
})()
