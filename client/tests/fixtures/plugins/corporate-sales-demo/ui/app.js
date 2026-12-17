// 法人営業「案件」の画面（見本）. Everything it shows comes through the bridge (window.acb):
//   today's ops   records.query, records.get, ui.open
//   PROPOSED ops  records.aggregate, records.linked, activity.list, approvals.status, files.read,
//                 connector.read, changes.next, consult.open  (answered on the demo path only)
// It writes nothing: what the AI writes and what a person approves happen outside this screen
// (the plugin's step and the core's approval cards); this screen shows them and opens the core.
(() => {
  const state = { stage: null, dealId: null, seq: 0, banner: null, deals: [], groups: [], detail: null, refreshing: false, refreshed: null }

  // ---- small DOM helpers (text only: nothing from data is parsed as HTML) ----
  function el(tag, cls, text) {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    if (text !== undefined && text !== null) n.textContent = String(text)
    return n
  }
  function btn(label, cls, onClick, attrs) {
    const b = el('button', `btn ${cls || ''}`.trim(), label)
    b.type = 'button'
    b.addEventListener('click', onClick)
    if (attrs) for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v)
    return b
  }
  const yen = n => `${Math.round(n).toLocaleString('ja-JP')}円`
  const man = n => (n >= 10000 ? `${(n / 10000).toLocaleString('ja-JP', { maximumFractionDigits: 1 })}万円` : yen(n))
  const day = iso => { if (!iso) return '—'; const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()}` }
  const dayLong = s => { if (!s) return '未定'; const [y, m, d] = s.slice(0, 10).split('-'); return `${Number(y)}/${Number(m)}/${Number(d)}` }
  const time = iso => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
  const open = recordId => window.acb.call('ui.open', { target: 'record', recordId })

  // ---- reading ----
  async function loadList() {
    const [agg, list] = await Promise.all([
      window.acb.call('records.aggregate', { type: 'deal', groupBy: 'stage', sum: ['amount'] }),
      window.acb.call('records.query', { type: 'deal', limit: 100, sort: { field: 'updated_at', order: 'desc' }, ...(state.stage ? { fields: { stage: state.stage } } : {}) }),
    ])
    state.groups = agg.ok ? agg.data.groups : []
    state.deals = list.ok ? list.data.records : []
    if (!state.dealId && state.deals[0]) state.dealId = state.deals[0].id
  }

  async function loadDetail() {
    if (!state.dealId) { state.detail = null; return }
    const recordId = state.dealId
    const [get, linked, activity, approvals] = await Promise.all([
      window.acb.call('records.get', { recordId }),
      window.acb.call('records.linked', { recordId, kinds: ['meeting', 'mail', 'task', 'decision'] }),
      window.acb.call('activity.list', { recordId }),
      window.acb.call('approvals.status', { recordId }),
    ])
    if (!get.ok) { state.detail = { error: get.error.message }; return }
    state.detail = {
      record: get.data.record,
      linked: linked.ok ? linked.data.records : [],
      entries: activity.ok ? activity.data.entries : [],
      writes: activity.ok ? activity.data.writes : [],
      sheet: activity.ok ? activity.data.sheet : null,
      approvals: approvals.ok ? approvals.data.approvals : [],
      decks: [],
    }
    // The proposal draft the step made: a deliverable linked to the deal (files.read reads only those).
    for (const e of state.detail.entries.filter(x => x.deliverable)) {
      const f = await window.acb.call('files.read', { recordId, path: e.deliverable })
      if (f.ok) state.detail.decks.push(f.data.deck)
    }
  }

  async function reload() {
    await loadList()
    await loadDetail()
    render()
  }

  // Change notifications (PROPOSED changes.next): wait, then read again.
  async function watch() {
    for (;;) {
      const a = await window.acb.call('changes.next', { since: state.seq })
      if (!a.ok) { await new Promise(r => setTimeout(r, 3000)); continue }
      if (a.data.seq !== state.seq) {
        state.seq = a.data.seq
        state.banner = a.data.banner
        await reload()
      }
    }
  }

  // ---- drawing ----
  function render() {
    const app = document.getElementById('app')
    app.removeAttribute('aria-busy')
    app.replaceChildren(header(), pipeline(), body())
  }

  function header() {
    const h = el('header', 'top')
    const left = el('div', 'top-left')
    left.append(el('h1', 'page-title', '案件'), el('span', 'muted', '田村さんの画面・HubSpot とつないでいます'))
    h.append(left)
    if (state.banner) {
      const b = el('div', `banner banner-${state.banner.kind}`)
      b.setAttribute('role', 'status')
      b.append(el('span', 'dot'), el('span', '', state.banner.text))
      h.append(b)
    }
    return h
  }

  function pipeline() {
    const wrap = el('section', 'pipeline')
    wrap.setAttribute('aria-label', '段階ごとの件数と金額')
    const max = Math.max(1, ...state.groups.map(g => g.sum.amount))
    const total = state.groups.reduce((n, g) => n + (g.value === 'won' ? 0 : g.sum.amount), 0)
    const all = el('button', `stage-col stage-all ${state.stage ? '' : 'is-on'}`)
    all.type = 'button'
    all.append(el('span', 'stage-label', '進行中の合計'), el('span', 'stage-amount', man(total)), el('span', 'stage-count', `${state.groups.filter(g => g.value !== 'won').reduce((n, g) => n + g.count, 0)}件`))
    all.addEventListener('click', () => { state.stage = null; reload() })
    wrap.append(all)
    for (const g of state.groups) {
      const col = el('button', `stage-col ${state.stage === g.value ? 'is-on' : ''} ${g.value === 'won' ? 'stage-won' : ''}`)
      col.type = 'button'
      col.setAttribute('aria-pressed', String(state.stage === g.value))
      const bar = el('span', 'stage-bar')
      const fill = el('span', 'stage-fill')
      fill.style.width = `${Math.round((g.sum.amount / max) * 100)}%`
      bar.append(fill)
      col.append(el('span', 'stage-label', g.label), el('span', 'stage-amount', man(g.sum.amount)), el('span', 'stage-count', `${g.count}件`), bar)
      col.addEventListener('click', () => { state.stage = state.stage === g.value ? null : g.value; reload() })
      wrap.append(col)
    }
    return wrap
  }

  function body() {
    const b = el('div', 'body')
    b.append(dealList(), dealCard())
    return b
  }

  function dealList() {
    const list = el('nav', 'deal-list')
    list.setAttribute('aria-label', '案件の一覧')
    if (state.deals.length === 0) list.append(el('p', 'muted pad', 'この段階の案件はありません'))
    for (const r of state.deals) {
      const f = r.fields
      const row = el('button', `deal-row ${r.id === state.dealId ? 'is-on' : ''}`)
      row.type = 'button'
      const line1 = el('span', 'deal-row-1')
      line1.append(el('span', 'deal-row-title', f.customer), el('span', 'deal-row-amount', man(f.amount)))
      const line2 = el('span', 'deal-row-2')
      line2.append(el('span', 'chip', f.stage_label), el('span', 'muted', `確度 ${f.confidence_label}・${f.assignee_name}`))
      const waiting = state.detail && r.id === state.dealId ? state.detail.approvals.filter(a => a.state === 'pending').length : 0
      if (waiting > 0) line2.append(el('span', 'chip chip-awaiting', `承認待ち ${waiting}`))
      row.append(line1, line2)
      row.addEventListener('click', () => { state.dealId = r.id; state.refreshed = null; reload() })
      list.append(row)
    }
    return list
  }

  function dealCard() {
    const card = el('article', 'deal-card')
    const d = state.detail
    if (!d) { card.append(el('p', 'muted pad', '案件を選んでください')); return card }
    if (d.error) { card.append(el('p', 'muted pad', d.error)); return card }
    const f = d.record.fields
    card.setAttribute('aria-label', `案件 ${d.record.title}`)

    // Head: who / what / where it stands, and the two actions.
    const head = el('div', 'card-head')
    const titles = el('div', '')
    titles.append(el('p', 'muted', f.customer), el('h2', 'card-title', d.record.title))
    const badges = el('div', 'badges')
    badges.append(el('span', 'chip', f.stage_label), el('span', 'chip', `確度 ${f.confidence_label}`))
    const pending = d.approvals.filter(a => a.state === 'pending')
    if (pending.length) badges.append(el('span', 'chip chip-awaiting', `承認待ち ${pending.length}件`))
    titles.append(badges)
    const actions = el('div', 'card-actions')
    actions.append(
      btn('AI に相談する', '', () => window.acb.call('consult.open', { recordId: d.record.id, ask: `「${d.record.title}」について、次の商談（${dayLong(f.next_meeting)}）までにすることを一緒に整理してください。` })),
      btn(state.refreshing ? '読み直しています…' : 'HubSpot から読み直す', '', refresh, state.refreshing ? { disabled: '' } : undefined),
    )
    head.append(titles, actions)
    card.append(head)
    if (state.refreshed) card.append(el('p', 'muted small', state.refreshed))

    // Facts.
    const facts = el('dl', 'facts')
    const fact = (label, value, extra) => {
      const box = el('div', 'fact')
      box.append(el('dt', '', label))
      const dd = el('dd', '', value)
      box.append(dd)
      if (extra) box.append(extra)
      facts.append(box)
    }
    fact('金額（見込み）', yen(f.amount))
    fact('受注予定日', dayLong(f.close_date))
    fact('次の商談', dayLong(f.next_meeting), window.acbSlots.nextMeetingCheck ? window.acbSlots.nextMeetingCheck() : null)
    fact('担当', f.assignee_name)
    card.append(facts)
    const next = el('p', 'next-step')
    next.append(el('span', 'label', '次のアクション'), el('span', '', f.next_step))
    card.append(next)

    if (d.entries.length) card.append(aiDid(d))
    if (d.writes.length) card.append(written(d))
    if (d.decks.length) card.append(proposal(d))
    card.append(linkedSection(d))
    return card
  }

  function section(title, note) {
    const s = el('section', 'sec')
    const h = el('div', 'sec-head')
    h.append(el('h3', 'sec-title', title))
    if (note) h.append(el('span', 'muted small', note))
    s.append(h)
    return s
  }

  function aiDid(d) {
    const s = section('AI がしたこと・人が決めたこと', 'なぜそうしたかと、もとにした発言')
    const ol = el('ol', 'timeline')
    for (const e of d.entries) {
      const li = el('li', 'tl-item')
      const top = el('div', 'tl-top')
      top.append(el('span', 'tl-time', time(e.at)), el('span', 'tl-what', e.what))
      li.append(top)
      const why = el('p', 'tl-why')
      why.append(el('span', 'label', 'なぜ'), el('span', '', e.why))
      li.append(why)
      if (e.quote) {
        const q = el('blockquote', 'quote')
        q.append(el('span', '', `「${e.quote}」`))
        if (e.meetingId) q.append(btn('議事録を開く', 'link', () => open(e.meetingId)))
        li.append(q)
      }
      ol.append(li)
    }
    s.append(ol)
    return s
  }

  const WRITE_STATE = {
    written: ['書きました', 'ok'],
    awaiting: ['承認待ち', 'awaiting'],
    approved: ['承認され、書きました', 'ok'],
    sent_back: ['差し戻されました', 'warn'],
  }

  function written(d) {
    const s = section('議事録から書いたもの', 'すぐ書いたものと、承認を待つもの')
    const approvals = Object.fromEntries(d.approvals.map(a => [a.id, a]))
    for (const [target, label] of [['crm', 'HubSpot'], ['sheet', '係数表']]) {
      const lines = d.writes.filter(w => w.target === target)
      if (!lines.length) continue
      const t = el('table', 'writes')
      t.setAttribute('aria-label', `${label}に書いたもの`)
      const cap = el('caption', '', label)
      t.append(cap)
      const thead = el('thead')
      const hr = el('tr')
      for (const c of ['項目', '前', '後', '']) hr.append(el('th', '', c))
      thead.append(hr)
      t.append(thead)
      const tb = el('tbody')
      for (const w of lines) {
        const tr = el('tr')
        const name = el('td', 'w-field')
        name.append(el('span', '', w.field), el('span', 'muted small block', w.why))
        tr.append(name, el('td', 'w-before', w.before), el('td', 'w-after', w.after))
        const st = el('td', 'w-state')
        const [word, tone] = WRITE_STATE[w.state]
        const a = w.approvalId ? approvals[w.approvalId] : null
        if (a && w.state === 'awaiting') {
          st.append(btn(`${word}（${a.approver}さん）`, `chip chip-${tone} chip-btn`, () => open(a.id)))
        } else {
          st.append(el('span', `chip chip-${tone}`, word))
        }
        tr.append(st)
        tb.append(tr)
      }
      t.append(tb)
      s.append(t)
    }
    if (d.sheet) {
      const p = el('p', 'muted small')
      p.textContent = `係数表のいまの行：計上月 ${d.sheet.month}・金額 ${yen(d.sheet.amount)}・係数 ${d.sheet.coefficient}・見込み額 ${yen(d.sheet.amount * d.sheet.coefficient)}`
      s.append(p)
    }
    return s
  }

  function proposal(d) {
    const s = section('次の商談の提案書（たたき台）', 'AI が作りました。送るのは田村さんです')
    for (const deck of d.decks) {
      const box = el('div', 'deck')
      const thumb = el('button', 'deck-thumb')
      thumb.type = 'button'
      thumb.setAttribute('aria-label', 'スライドで見る')
      thumb.append(el('span', 'deck-thumb-kicker', '提案書（たたき台）'), el('span', 'deck-thumb-title', deck.slides[0].heading), el('span', 'deck-thumb-count', `${deck.slides.length}枚`))
      thumb.addEventListener('click', () => window.acbSlides.show(deck))
      const info = el('div', 'deck-info')
      info.append(el('p', 'deck-title', deck.title))
      const why = el('p', 'small')
      why.append(el('span', 'label', 'なぜ作ったか'), el('span', '', deck.why))
      info.append(why)
      info.append(el('p', 'label', '確かめてほしいこと'))
      const ul = el('ul', 'checks')
      for (const c of deck.check) ul.append(el('li', '', c))
      info.append(ul)
      const row = el('div', 'row')
      row.append(btn('スライドで見る', 'btn-primary', () => window.acbSlides.show(deck)), btn('ファイルを開く', '', () => window.acb.call('ui.open', { target: 'file', path: deck.path })))
      info.append(row)
      if (window.acbSlots.aiCost) info.append(window.acbSlots.aiCost())
      box.append(thumb, info)
      s.append(box)
    }
    return s
  }

  const KIND = { meeting: '会議', mail: 'メール', task: 'やること', decision: '決めたこと' }
  function linkedSection(d) {
    const s = section('つながっているもの', '押すと、その記録を開きます')
    const grid = el('div', 'linked')
    for (const kind of ['meeting', 'mail', 'task', 'decision']) {
      const items = d.linked.filter(r => r.kind === kind)
      const col = el('div', 'linked-col')
      col.append(el('h4', 'linked-head', `${KIND[kind]}（${items.length}）`))
      if (!items.length) col.append(el('p', 'muted small', 'まだありません'))
      for (const r of items) {
        const item = el('button', 'linked-item')
        item.type = 'button'
        const t = el('span', 'linked-title', r.title)
        const meta = el('span', 'muted small', `${day(r.at)}・${r.stateLabel}`)
        item.append(t, meta)
        if (r.byAi) item.append(el('span', 'chip chip-ai', 'AI が作成'))
        item.addEventListener('click', () => open(r.id))
        col.append(item)
      }
      grid.append(col)
    }
    s.append(grid)
    return s
  }

  async function refresh() {
    state.refreshing = true
    render()
    const a = await window.acb.call('connector.read', { operation: 'refresh_deal', recordId: state.dealId })
    state.refreshing = false
    state.refreshed = a.ok ? 'HubSpot と同じです（いま読み直しました）' : `読み直せませんでした：${a.error.message}`
    render()
  }

  window.acb.ready.then(async () => {
    const ctx = window.acb.context
    if (ctx.slot === 'record_section' && ctx.recordId) state.dealId = ctx.recordId
    await reload()
    void watch()
  })
})()
