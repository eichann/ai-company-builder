// 「できること・これから」の画面（見本）. Everything it shows comes through the bridge (window.acb):
//   today's ops   records.query (ability, plan_item, wish, weekly_news), records.act (私も), approvals.request (答え), ui.open
//   PROPOSED ops  records.create (リクエストを送る), viewer.get (誰が見ているか・役割), changes.next (変わったら描き直す)
// It approves nothing itself: the decider's answer to a wish is approved on the core's approval card, which this
// screen only asks for and opens.
(() => {
  const state = {
    view: 'abilities', focusId: null, seq: 0, banner: null, me: null,
    abilities: [], plans: [], wishes: [], news: [],
    area: 'すべて', query: '', draft: '', sending: false,
    metooOpen: null, metooText: '', answer: null,
  }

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
  function link(label, onClick) { const b = el('button', 'link', label); b.type = 'button'; b.addEventListener('click', onClick); return b }
  const chip = (text, tone) => el('span', `chip ${tone ? `chip-${tone}` : ''}`.trim(), text)
  const json = (v, d) => { try { return v ? JSON.parse(v) : d } catch { return d } }
  const call = (op, args) => window.acb.call(op, args)
  const isDecider = () => !!state.me && state.me.roles.includes('decider')

  const STATUS = { thinking: '考え中', building: '作っている', trying: '試している', soon: 'もうすぐ', done: '入った' }
  const STATUS_TONE = { thinking: '', building: 'info', trying: 'awaiting', soon: 'ok', done: 'ok' }
  const STATUS_ORDER = ['thinking', 'building', 'trying', 'soon']
  const ANSWER = { do: ['やる', 'ok'], dont: ['やらない', ''], hold: ['保留', 'warn'] }
  const WHEN_CHOICES = ['今月', '1月ごろ', '2〜3月ごろ', '4月以降']

  // ---- reading ----
  async function load() {
    const [me, a, p, w, n] = await Promise.all([
      call('viewer.get', {}),
      call('records.query', { type: 'ability', limit: 200 }),
      call('records.query', { type: 'plan_item', limit: 200 }),
      call('records.query', { type: 'wish', limit: 200 }),
      call('records.query', { type: 'weekly_news', limit: 20 }),
    ])
    state.me = me.ok ? me.data : null
    state.abilities = a.ok ? a.data.records : []
    state.plans = p.ok ? p.data.records : []
    state.wishes = w.ok ? w.data.records : []
    state.news = n.ok ? n.data.records : []
  }

  async function watch() {
    for (;;) {
      const a = await call('changes.next', { since: state.seq })
      if (!a.ok) { await new Promise(r => setTimeout(r, 3000)); continue }
      if (a.data.seq !== state.seq) {
        const first = state.seq === 0
        state.seq = a.data.seq
        state.banner = a.data.banner
        await load()
        // Demo only: follow the story to the screen it is about.
        const f = a.data.focus
        const key = `${f.view}:${f.id || ''}`
        if (first || key !== state.lastFocus) { state.lastFocus = key; state.view = f.view; state.focusId = f.id || null }
        render()
        if (state.focusId) document.querySelector(`[data-id="${state.focusId}"]`)?.scrollIntoView({ block: 'start' })
      }
    }
  }

  // ---- drawing ----
  function render() {
    const app = document.getElementById('app')
    app.removeAttribute('aria-busy')
    const main = el('section', 'main')
    main.setAttribute('aria-label', '中身')
    const col = el('div', 'column')
    main.append(col)
    if (state.view === 'abilities') abilitiesView(col)
    else if (state.view === 'plans') plansView(col)
    else if (state.view === 'wishes') wishesView(col)
    else newsView(col)
    app.replaceChildren(header(), main)
  }

  function header() {
    const h = el('header', 'top')
    const row = el('div', 'top-row')
    const left = el('div', 'grow')
    left.append(el('h1', 'page-title', 'ACB でできること・これから'), el('p', 'muted small', 'ACB を使っているみなさんと、開発チームが同じものを見ています'))
    row.append(left)
    if (state.me) row.append(el('p', 'muted small nowrap', `${state.me.today} ・ ${state.me.name}さん（${state.me.team}${isDecider() ? '・決める人' : ''}）`))
    const nav = el('nav', 'nav')
    nav.setAttribute('aria-label', '見るもの')
    const waiting = state.wishes.filter(w => w.state === 'deciding' && !w.fields.approval_id).length
    const items = [['abilities', 'できること', null], ['plans', 'これから', null], ['wishes', 'リクエスト', isDecider() && waiting ? waiting : null], ['news', '最近入ったこと', null]]
    for (const [view, label, n] of items) {
      const b = el('button', state.view === view ? 'is-on' : '')
      b.type = 'button'
      b.append(el('span', '', label))
      if (n) b.append(el('span', 'count count-warn', n))
      b.addEventListener('click', () => { state.view = view; state.focusId = null; render() })
      nav.append(b)
    }
    h.append(row, nav)
    if (state.banner) {
      const b = el('div', `banner banner-${state.banner.kind}`)
      b.setAttribute('role', 'status')
      b.append(el('span', 'dot'), el('span', '', state.banner.text))
      h.append(b)
    }
    return h
  }

  // ---- できること ----
  function abilitiesView(col) {
    col.append(el('p', 'lead', '今の ACB と、業務のプラグインでできることです。やりたいことの言葉で探せます。'))
    const search = el('input', 'search')
    search.type = 'search'
    search.placeholder = 'やりたいことで探す（例：議事録、返事、提案書）'
    search.value = state.query
    search.setAttribute('aria-label', 'やりたいことで探す')
    search.addEventListener('input', () => { state.query = search.value; drawList() })
    const areas = ['すべて', ...new Set(state.abilities.map(a => a.fields.area))]
    const chips = el('div', 'filters')
    chips.setAttribute('aria-label', '分野')
    for (const a of areas) {
      const b = el('button', `filter ${state.area === a ? 'is-on' : ''}`, a === '法人営業' ? '法人営業（プラグイン）' : a)
      b.type = 'button'
      b.addEventListener('click', () => { state.area = a; render() })
      chips.append(b)
    }
    const list = el('div', 'groups')
    col.append(search, chips, list)
    function drawList() {
      const q = state.query.trim()
      const shown = state.abilities.filter(a => (state.area === 'すべて' || a.fields.area === state.area) && (!q || `${a.title}${a.fields.where}`.includes(q)))
      list.replaceChildren()
      const byArea = new Map()
      for (const a of shown) { if (!byArea.has(a.fields.area)) byArea.set(a.fields.area, []); byArea.get(a.fields.area).push(a) }
      for (const [area, items] of byArea) {
        const g = el('section', 'group')
        const head = el('h2', 'group-title', area)
        if (area === '法人営業') head.append(chip('業務のプラグイン'))
        g.append(head)
        const ul = el('ul', 'rows')
        for (const a of items) {
          const li = el('li', `ability ${a.fields.is_new ? 'is-new' : ''}`)
          li.dataset.id = a.id
          const t = el('p', 'row-title', a.title)
          if (a.fields.is_new) t.append(chip('新しく入った', 'ok'))
          const meta = el('p', 'row-meta')
          meta.append(el('span', '', `どこで：${a.fields.where}`), el('span', 'sep', '・'), el('span', '', a.fields.since))
          li.append(t, meta)
          if (a.fields.from_wish) li.append(el('p', 'row-meta', 'みなさんのリクエストから生まれました'))
          ul.append(li)
        }
        g.append(ul)
        list.append(g)
      }
      if (!shown.length) list.append(el('p', 'muted', '見つかりませんでした。'))
      const foot = el('p', 'foot')
      foot.append(el('span', 'muted', 'やりたいことが見つからないときは '), link('リクエストする', () => { state.view = 'wishes'; render() }))
      list.append(foot)
    }
    drawList()
  }

  // ---- これから ----
  function bucketLabel(b) {
    const jan = state.me && state.me.today.startsWith('1/')
    if (b === 'dec') return jan ? '12月' : '今月（12月）'
    if (b === 'jan') return jan ? '今月（1月）' : '1月'
    if (b === 'febmar') return '2〜3月'
    return 'その先'
  }
  function plansView(col) {
    col.append(el('p', 'lead', 'これからできるようになることです。時期はおおよそで、ずれたときは前の時期と理由を残します。'))
    const legend = el('p', 'legend small muted')
    legend.append(el('span', '', '進み方：'))
    STATUS_ORDER.forEach((s, i) => { legend.append(chip(STATUS[s], STATUS_TONE[s])); if (i < STATUS_ORDER.length - 1) legend.append(el('span', 'arrow', '→')) })
    col.append(legend)
    const open = state.plans.filter(p => p.state !== 'done')
    for (const b of ['dec', 'jan', 'febmar', 'later']) {
      const items = open.filter(p => p.fields.bucket === b)
      if (!items.length) continue
      const g = el('section', 'group')
      g.append(el('h2', 'group-title', bucketLabel(b)))
      const ul = el('ul', 'rows')
      for (const p of items) ul.append(planRow(p))
      g.append(ul)
      col.append(g)
    }
    const done = state.plans.filter(p => p.state === 'done')
    if (done.length) {
      const g = el('section', 'group')
      g.append(el('h2', 'group-title muted', '入ったもの'))
      const p = el('p', 'small muted')
      p.append(el('span', '', `${done.map(d => `「${d.title}」`).join('')} は入りました。 `), link('最近入ったこと', () => { state.view = 'news'; render() }))
      g.append(p)
      col.append(g)
    }
  }
  function planRow(p) {
    const li = el('li', `plan ${state.focusId === p.id ? 'is-focus' : ''}`)
    li.dataset.id = p.id
    const top = el('div', 'plan-top')
    const text = el('div', 'grow')
    const t = el('p', 'row-title', p.title)
    text.append(t, el('p', 'row-sub', p.fields.what))
    top.append(text, chip(STATUS[p.state], STATUS_TONE[p.state]))
    li.append(top)
    li.append(progress(p))
    const meta = el('p', 'row-meta')
    meta.append(el('span', 'tag', p.fields.area === '法人営業' ? '法人営業（プラグイン）' : p.fields.area), el('span', 'sep', '・'))
    const when = el('span', 'when')
    if (p.fields.slipped_was) { when.append(el('s', 'was', p.fields.slipped_was), el('span', '', ' → ')) }
    when.append(el('strong', '', p.fields.when))
    meta.append(when, el('span', 'sep', '・'), el('span', '', `更新 ${p.fields.updated}`))
    if (p.fields.from_wish) meta.append(el('span', 'sep', '・'), chip(`リクエストから（${p.fields.from_wish_people}人）`, 'ai'))
    if (p.fields.why) { meta.append(el('span', 'sep', '・')); meta.append(link('なぜこの順番？', () => call('ui.open', { target: 'file', path: p.fields.why }))) }
    li.append(meta)
    if (p.fields.slipped_why) li.append(el('p', 'slip', `${p.fields.slipped_was}から ${p.fields.when} にずれました：${p.fields.slipped_why}`))
    return li
  }
  /** Plugin development progress in words (見本ができた → 作っている → …); without steps, the four statuses. */
  function progress(p) {
    const steps = json(p.fields.steps, [])
    const list = steps.length ? steps : STATUS_ORDER.map(s => ({ label: STATUS[s], done: STATUS_ORDER.indexOf(s) < STATUS_ORDER.indexOf(p.state), now: s === p.state }))
    const ol = el('ol', 'steps')
    ol.setAttribute('aria-label', '進み具合')
    for (const s of list) {
      const li = el('li', s.done ? 'done' : s.now ? 'now' : '')
      li.append(el('span', 'pip'), el('span', '', s.label))
      if (s.at) li.append(el('span', 'at', s.at))
      ol.append(li)
    }
    return ol
  }

  // ---- リクエスト ----
  function wishesView(col) {
    const box = el('section', 'compose')
    box.setAttribute('aria-label', 'リクエストを書く')
    box.append(el('h2', 'compose-title', 'ACB で、こういうことをしたい'))
    const ta = el('textarea', 'input')
    ta.rows = 3
    ta.placeholder = '例：商談の前に、前回の話を1枚にまとめてほしい'
    ta.value = state.draft
    ta.setAttribute('aria-label', 'したいこと')
    ta.addEventListener('input', () => { state.draft = ta.value; send.disabled = !ta.value.trim() || state.sending })
    const row = el('div', 'compose-foot')
    row.append(el('p', 'small muted grow', 'ふだんの言葉で大丈夫です。AI が、もうできることや似たリクエストを探して整理します。やる・やらないは開発の決める人が決めて、理由といっしょにお返しします。'))
    const send = btn('送る', 'btn-primary', async () => {
      state.sending = true; send.disabled = true
      const a = await call('records.create', { type: 'wish', fields: { words: state.draft } })
      state.sending = false
      if (a.ok) { state.draft = ''; state.focusId = a.data.recordId }
      await reload()
    })
    send.disabled = !state.draft.trim()
    row.append(send)
    box.append(ta, row)
    // The decider answers here; asking is for everyone else (one short line keeps the page calm).
    if (!isDecider()) col.append(box)
    else col.append(el('p', 'lead', 'みなさんからのリクエストです。答えは、本体の承認カードで確かめてから届きます。'))

    const before = state.wishes.filter(w => ['tidying', 'open', 'deciding'].includes(w.state))
    const after = state.wishes.filter(w => !['tidying', 'open', 'deciding'].includes(w.state))
    const g1 = el('section', 'group')
    g1.append(el('h2', 'group-title', 'まだ決まっていないもの'))
    const ul1 = el('ul', 'rows')
    before.forEach(w => ul1.append(wishRow(w)))
    if (!before.length) ul1.append(el('li', 'muted small', 'ありません。'))
    g1.append(ul1)
    const g2 = el('section', 'group')
    g2.append(el('h2', 'group-title', '答えたもの'))
    const ul2 = el('ul', 'rows')
    after.forEach(w => ul2.append(wishRow(w)))
    g2.append(ul2)
    col.append(g1, g2)
  }
  function wishRow(w) {
    const f = w.fields
    const li = el('li', `wish ${state.focusId === w.id ? 'is-focus' : ''}`)
    li.dataset.id = w.id
    const top = el('div', 'plan-top')
    const text = el('div', 'grow')
    text.append(el('p', 'row-title', w.state === 'tidying' ? '（AI が整理しています）' : w.title))
    const quote = el('p', 'quote')
    quote.append(el('span', '', `「${f.words}」`), el('span', 'who', ` — ${f.by_name}さん・${f.at}`))
    text.append(quote)
    top.append(text)
    if (f.area) top.append(chip(f.area === '法人営業' ? '法人営業（プラグイン）' : f.area))
    li.append(top)

    if (w.state === 'tidying') li.append(aiNote(['もうできることと、似たリクエストを探しています…']))
    else if (f.partly || f.merged) {
      const lines = []
      if (f.partly) lines.push(f.partly)
      if (f.merged) lines.push(f.merged)
      const n = aiNote(lines)
      if (f.partly_ability) { const p = el('p', ''); p.append(link('できること で見る', () => { state.view = 'abilities'; state.focusId = f.partly_ability; state.area = 'すべて'; render() })); n.append(p) }
      li.append(n)
    }

    const metoo = json(f.metoo, [])
    if (metoo.length) {
      const m = el('div', 'metoo')
      m.append(el('p', 'metoo-head', `私も ${metoo.length}人`))
      const ul = el('ul', '')
      for (const x of metoo) {
        const r = el('li', '')
        r.append(el('span', 'who', `${x.name}さん（${x.team}）`))
        if (x.situation) r.append(el('span', '', `　${x.situation}`))
        ul.append(r)
      }
      m.append(ul)
      li.append(m)
    }

    const answer = json(f.answer, null)
    if (answer) {
      const a = el('div', 'answer')
      const [label, tone] = ANSWER[answer.decision]
      const head = el('p', 'row')
      head.append(chip(label, tone))
      if (answer.when) head.append(el('strong', '', answer.when))
      head.append(el('span', 'muted small', `${answer.by}さん・${answer.at}`))
      a.append(head, el('p', '', answer.reason))
      if (f.plan_id) { const p = el('p', ''); p.append(link('これから で見る', () => { state.view = 'plans'; state.focusId = f.plan_id; render() })); a.append(p) }
      li.append(a)
    } else if (w.state === 'already') {
      // nothing more: the AI note points to できること
    } else if (f.approval_id && f.approval_state === 'pending') {
      const p = el('p', 'row small')
      p.append(chip('承認待ち', 'awaiting'), el('span', 'muted', '答えは、本体の承認カードで確かめてから届きます'), link('カードを開く', () => call('ui.open', { target: 'record', recordId: f.approval_id })))
      li.append(p)
    } else if (w.state !== 'tidying') {
      const actions = el('div', 'row')
      const mine = f.by === undefined ? false : f.by_name === state.me?.name
      const already = metoo.some(x => x.mine)
      if (!mine && !already && !isDecider()) {
        if (state.metooOpen === w.id) {
          const inp = el('input', 'input inline')
          inp.placeholder = 'あなたの場合は？（なくても大丈夫）'
          inp.setAttribute('aria-label', 'あなたの場合')
          inp.value = state.metooText
          inp.addEventListener('input', () => { state.metooText = inp.value })
          actions.append(inp, btn('私も', 'btn-primary', async () => { await call('records.act', { recordId: w.id, action: 'me_too', expectedVersion: w.version, note: state.metooText }); state.metooOpen = null; state.metooText = ''; await reload() }))
        } else actions.append(btn('私も', '', () => { state.metooOpen = w.id; render() }))
      }
      if (mine) actions.append(el('span', 'small muted', 'あなたのリクエストです。決まったらお知らせします。'))
      if (already) actions.append(el('span', 'small muted', '「私も」を書きました'))
      if (!isDecider() && !mine) actions.append(el('span', 'small muted', '決めるのは開発の決める人です'))
      li.append(actions)
      if (isDecider()) li.append(decideBox(w))
    }
    return li
  }
  function aiNote(lines) {
    const n = el('div', 'ai-note')
    const head = el('p', 'ai-head')
    head.append(el('span', 'dot'), el('span', '', 'AI の整理'))
    n.append(head)
    for (const l of lines) n.append(el('p', '', l))
    return n
  }
  /** The decider only: pick an answer here, approve it on the core's card. */
  function decideBox(w) {
    if (!state.answer || state.answer.id !== w.id) state.answer = { id: w.id, decision: null, when: '1月ごろ', reason: '' }
    const a = state.answer
    const box = el('section', 'decide')
    box.setAttribute('aria-label', '決める')
    box.append(el('h3', 'decide-title', '決める（決める人だけ）'))
    const seg = el('div', 'seg')
    seg.setAttribute('role', 'radiogroup')
    seg.setAttribute('aria-label', '答え')
    for (const d of ['do', 'dont', 'hold']) {
      const b = el('button', a.decision === d ? 'is-on' : '', ANSWER[d][0])
      b.type = 'button'
      b.setAttribute('role', 'radio')
      b.setAttribute('aria-checked', String(a.decision === d))
      b.addEventListener('click', () => {
        a.decision = d
        if (!a.reason) a.reason = d === 'do' ? '法人営業プラグインの画面に「商談の前」として入れます。画面ができる 1月ごろに。' : ''
        render()
      })
      seg.append(b)
    }
    box.append(seg)
    if (a.decision === 'do') {
      const r = el('label', 'field')
      r.append(el('span', 'small muted', 'いつごろ（幅で）'))
      const sel = el('select', 'input')
      for (const c of WHEN_CHOICES) { const o = el('option', '', c); o.value = c; if (c === a.when) o.selected = true; sel.append(o) }
      sel.addEventListener('change', () => { a.when = sel.value })
      r.append(sel)
      box.append(r)
    }
    if (a.decision) {
      const r = el('label', 'field')
      r.append(el('span', 'small muted', 'リクエストした人に伝える理由'))
      const ta = el('textarea', 'input')
      ta.rows = 2
      ta.value = a.reason
      ta.addEventListener('input', () => { a.reason = ta.value; go.disabled = !ta.value.trim() })
      r.append(ta)
      box.append(r)
    }
    const go = btn('この答えで承認へ', 'btn-primary', async () => {
      const ans = await call('approvals.request', { recordId: w.id, operation: 'answer_wish', input: { decision: a.decision, when: a.decision === 'do' ? a.when : null, reason: a.reason } })
      if (ans.ok) await call('ui.open', { target: 'record', recordId: ans.data.approval.id })
      await reload()
    })
    go.disabled = !a.decision || !a.reason.trim()
    const foot = el('div', 'row')
    foot.append(go, el('span', 'small muted', 'やる と決めると「これから」に入ります'))
    box.append(foot)
    return box
  }

  // ---- 最近入ったこと ----
  function newsView(col) {
    col.append(el('p', 'lead', '週ごとに、ACB に入ったことです。AI が下書きし、開発の決める人が確かめています。'))
    for (const n of state.news) {
      const g = el('section', 'group')
      const head = el('h2', 'group-title', n.title)
      head.append(el('span', 'caption muted', n.fields.checked))
      g.append(head)
      const ul = el('ul', 'rows')
      for (const it of json(n.fields.items, [])) {
        const li = el('li', 'news')
        const t = el('p', 'row-title', it.text)
        const w = it.wish && state.wishes.find(x => x.id === it.wish)
        const mineToo = w && (w.fields.by_name === state.me?.name || json(w.fields.metoo, []).some(x => x.mine))
        if (mineToo) t.append(chip('あなたのリクエスト', 'ai'))
        const meta = el('p', 'row-meta')
        meta.append(el('span', 'tag', it.area === '法人営業' ? '法人営業（プラグイン）' : it.area), el('span', 'sep', '・'), el('span', '', `アプリ ${it.version}`))
        if (w) meta.append(el('span', 'sep', '・'), el('span', '', `${w.fields.by_name}さんほか ${json(w.fields.metoo, []).length}人のリクエストから`))
        li.append(t, meta)
        ul.append(li)
      }
      g.append(ul)
      col.append(g)
    }
  }

  async function reload() { await load(); render() }

  window.acb.ready.then(async () => { await load(); render(); void watch() })
})()
