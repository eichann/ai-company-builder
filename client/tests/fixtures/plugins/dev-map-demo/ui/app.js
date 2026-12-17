// 「ACB開発の地図」の画面（見本）. Everything it shows comes through the bridge (window.acb):
//   today's ops   records.query (feature_area … event_draft),
//                 records.act (決めることに答える・アイデアを決める・AI の下書きを確かめる), ui.open (話題のファイル)
//   PROPOSED ops  records.create (アイデアを足す), records.search (全部から探す), viewer.get (誰が・役割・前に見た時),
//                 changes.next (変わったら描き直す), code.open (決まりの文書・テストを読むだけで開く)
// It restates no behaviour: 今どう動くか is a short AI summary that points at the code, the source of truth.
(() => {
  const state = {
    view: 'bench', featureId: null, section: null, focusId: null, seq: 0, banner: null, me: null,
    areas: [], features: [], decisions: [], history: [], plans: [], ideas: [], questions: [], work: [], changes: [], drafts: [],
    query: '', hits: null, openQ: null, pick: {}, why: {}, ideaText: '', dropOpen: null, dropText: '',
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
  function link(label, onClick, cls) { const b = el('button', `link ${cls || ''}`.trim(), label); b.type = 'button'; b.addEventListener('click', onClick); return b }
  const chip = (text, tone) => el('span', `chip ${tone ? `chip-${tone}` : ''}`.trim(), text)
  const json = (v, d) => { try { return v ? JSON.parse(v) : d } catch { return d } }
  const call = (op, args) => window.acb.call(op, args)
  const isDecider = () => !!state.me && state.me.roles.includes('decider')
  const F = id => state.features.find(f => f.id === id)
  const areaOf = f => state.areas.find(a => a.id === f.fields.area)
  const sep = () => el('span', 'sep', '・')
  const byFeature = (list, id) => list.filter(r => r.fields.feature === id)
  const openQuestions = () => state.questions.filter(q => !json(q.fields.answer, null))

  const KIND = { built: ['作った', 'ok'], decided: ['決めた', 'info'], found: ['見つかった', 'warn'], fixing: ['直している', 'awaiting'], released: ['配った', 'ok'], stopped: ['止めている', ''] }
  const PLAN = { thinking: ['考え中', ''], building: ['作っている', 'info'], review: ['マージ待ち', 'awaiting'], held: ['止まっている', 'warn'] }
  const WORK = { ready: ['マージ待ち', 'CI 通過', 'awaiting'], draft: ['下書き', 'CI 通過', ''], failing: ['CI が落ちている', 'CI 失敗', 'danger'], held: ['止めている', '', 'warn'], sample: ['見本', '', 'proposed'] }

  // ---- reading ----
  async function load() {
    const types = ['feature_area', 'feature', 'design_decision', 'feature_event', 'plan_item', 'idea', 'open_question', 'pull_request', 'change_note', 'event_draft']
    const [me, ...lists] = await Promise.all([call('viewer.get', {}), ...types.map(type => call('records.query', { type, limit: 200 }))])
    state.me = me.ok ? me.data : null
    const keys = ['areas', 'features', 'decisions', 'history', 'plans', 'ideas', 'questions', 'work', 'changes', 'drafts']
    keys.forEach((k, i) => { state[k] = lists[i].ok ? lists[i].data.records : [] })
  }
  async function reload() { await load(); render() }

  async function runSearch(q) {
    state.query = q
    state.view = 'search'
    const a = await call('records.search', { q })
    state.hits = a.ok ? a.data.hits : []
    render()
  }

  async function watch() {
    for (;;) {
      const a = await call('changes.next', { since: state.seq })
      if (!a.ok) { await new Promise(r => setTimeout(r, 3000)); continue }
      if (a.data.seq === state.seq) continue
      const first = state.seq === 0
      state.seq = a.data.seq
      state.banner = a.data.banner
      await load()
      // Demo only: follow the story to the screen it is about.
      const f = a.data.focus
      const key = JSON.stringify(f)
      if (first || key !== state.lastFocus) {
        state.lastFocus = key
        if (f.view === 'search') { await runSearch(f.query || ''); continue }
        go(f.view, f.id, f.section)
      } else render()
    }
  }

  function go(view, id, section, focusId) {
    state.view = view
    state.featureId = view === 'feature' ? id : state.featureId
    state.section = section || null
    state.focusId = focusId || (view === 'feature' ? null : id) || null
    if (view === 'questions' && id) state.openQ = id
    render()
    const target = view === 'map' ? null : state.focusId ? document.querySelector(`[data-id="${state.focusId}"]`) : section ? document.getElementById(`sec-${section}`) : null
    if (target) target.scrollIntoView({ block: 'start' })
    else document.querySelector('.main')?.scrollTo(0, 0)
  }
  const openFeature = (id, section, focusId) => go('feature', id, section, focusId)

  // ---- drawing ----
  function render() {
    const app = document.getElementById('app')
    app.removeAttribute('aria-busy')
    const main = el('section', 'main')
    main.setAttribute('aria-label', '中身')
    const col = el('div', 'column')
    main.append(col)
    if (state.view === 'bench') benchView(col)
    else if (state.view === 'questions') questionsView(col)
    else if (state.view === 'map') { col.classList.add('wide'); mapView(col) }
    else if (state.view === 'feature') featureView(col)
    else if (state.view === 'search') searchView(col)
    else recentView(col)
    app.replaceChildren(header(), main)
  }

  function header() {
    const h = el('header', 'top')
    const row = el('div', 'top-row')
    const left = el('div', 'grow')
    left.append(el('h1', 'page-title', 'ACB開発の地図'), el('p', 'muted small', '機能ごとに、今の動き・決めたこと・経緯・これから・アイデアを1か所に。動きの正本はコードです'))
    row.append(left)
    if (state.me) row.append(el('p', 'muted small nowrap', `${state.me.today} ・ ${state.me.name}さん（${isDecider() ? '決める人' : state.me.team}）`))
    const navRow = el('div', 'nav-row')
    const nav = el('nav', 'nav')
    nav.setAttribute('aria-label', '見るもの')
    const newCount = state.changes.length + state.drafts.length
    const items = [['bench', '作業台', null, ''], ['questions', '決めること', openQuestions().length || null, 'count-warn'], ['map', '機能の地図', null, ''], ['recent', '最近変わったこと', newCount || null, '']]
    for (const [view, label, n, cls] of items) {
      const on = state.view === view || (view === 'map' && state.view === 'feature')
      const b = el('button', on ? 'is-on' : '')
      b.type = 'button'
      b.append(el('span', '', label))
      if (n) b.append(el('span', `count ${cls}`.trim(), n))
      b.addEventListener('click', () => go(view))
      nav.append(b)
    }
    const search = el('input', 'top-search')
    search.type = 'search'
    search.placeholder = '探す（例：メール 返信 見える）'
    search.setAttribute('aria-label', '地図の中を探す')
    search.value = state.view === 'search' ? state.query : ''
    search.addEventListener('keydown', e => { if (e.key === 'Enter' && search.value.trim()) void runSearch(search.value.trim()) })
    navRow.append(nav, search)
    h.append(row, navRow)
    if (state.banner) {
      const b = el('div', `banner banner-${state.banner.kind}`)
      b.setAttribute('role', 'status')
      b.append(el('span', 'dot'), el('span', '', state.banner.text))
      h.append(b)
    }
    return h
  }

  function featureLink(id, section, focusId) {
    const f = F(id)
    if (!f) return el('span')
    const a = areaOf(f)
    return link(`${a ? a.title : ''} › ${f.title}`, () => openFeature(id, section, focusId))
  }
  function decisionLink(id) {
    const d = state.decisions.find(x => x.id === id)
    if (!d) return el('span')
    return link(d.fields.num, () => openFeature(d.fields.feature, null, d.id), 'mono')
  }
  function prLink(n) { return link(`#${n}`, () => go('bench', `work-${n}`), 'mono') }
  function group(title, id, side) {
    const g = el('section', 'group')
    if (id) g.id = `sec-${id}`
    const t = el('h2', 'group-title', title)
    if (side) { const s = el('span', 'side small muted'); s.append(side); t.append(s) }
    g.append(t)
    return g
  }

  // ---- 作業台 ----
  function benchView(col) {
    col.append(el('p', 'lead', '今動いているものです。PR と CI は GitHub から読むだけの写し（12/17 16:10）。どの PR も、触れた機能と決めたことにつながっています。'))
    const facts = el('div', 'facts')
    const fact = (k, v) => { const f = el('div', 'fact'); f.append(el('span', 'k', k), el('span', 'v', v)); return f }
    facts.append(fact('配っているアプリ', '0.8.7（12/17）'), fact('今日マージ', '9本'), fact('マージ待ち', `${state.work.filter(w => w.fields.state === 'ready').length}本`), fact('止めている', `${state.work.filter(w => w.fields.state === 'held').length}本`))
    col.append(facts)
    const qs = openQuestions()
    if (qs.length && isDecider()) {
      const line = el('div', 'ask-line')
      line.append(el('span', 'dot'), el('span', 'grow', `阿部さんが決めることが ${qs.length}件あります（いちばん上：「${qs[0].title}」）`), link('決めることへ', () => go('questions', qs[0].id)))
      col.append(line)
    }
    for (const st of ['ready', 'failing', 'draft', 'held', 'sample']) {
      const list = state.work.filter(w => w.fields.state === st)
      if (!list.length) continue
      const [label] = WORK[st]
      const g = group(label, `work-${st}`, `${list.length}本`)
      const ul = el('ul', 'rows')
      for (const w of list) {
        const li = el('li', state.focusId === w.id ? 'is-focus' : '')
        li.dataset.id = w.id
        const r = el('div', 'work-row')
        r.append(el('span', 'pr', `#${w.fields.pr}`), el('span', 'row-title', w.title))
        const right = el('span', 'row')
        if (WORK[st][1]) right.append(chip(WORK[st][1], st === 'failing' ? 'danger' : 'ok'))
        if (w.fields.since) right.append(chip(`${w.fields.since} から`, 'warn'))
        r.append(right)
        const meta = el('div', 'row-meta')
        meta.append(featureLink(w.fields.feature, 'work', w.id))
        const ds = json(w.fields.decisions, [])
        if (ds.length) { meta.append(sep(), el('span', '', '触れた決定')); ds.forEach(d => meta.append(decisionLink(d))) }
        if (w.fields.note) meta.append(sep(), el('span', '', w.fields.note))
        r.append(meta)
        li.append(r)
        ul.append(li)
      }
      g.append(ul)
      col.append(g)
    }
    col.append(el('p', 'small subtle', 'ほかに、依存の更新（自動の PR）が 10本あります。ここには出しません。'))
  }

  // ---- 決めること ----
  function questionsView(col) {
    col.append(el('p', 'lead', '阿部さんが決めることを、ここに集めています。答えると、その機能の「決めたこと」と話題のファイルに、なぜといっしょに残ります。'))
    const open = openQuestions()
    const done = state.questions.filter(q => json(q.fields.answer, null))
    if (!state.openQ && open[0]) state.openQ = open[0].id
    const g = group('まだ決めていない', 'open', `${open.length}件`)
    const ul = el('ul', 'rows')
    for (const q of open) ul.append(questionRow(q))
    if (!open.length) ul.append(el('li', 'empty', '決めることはありません'))
    g.append(ul)
    col.append(g)
    if (done.length) {
      const g2 = group('決めた', 'done')
      const ul2 = el('ul', 'rows')
      for (const q of done) ul2.append(questionRow(q))
      g2.append(ul2)
      col.append(g2)
    }
  }

  function questionRow(q) {
    const li = el('li', state.focusId === q.id && json(q.fields.answer, null) ? 'is-focus' : '')
    li.dataset.id = q.id
    const ans = json(q.fields.answer, null)
    const options = json(q.fields.options, [])
    const rec = json(q.fields.recommend, {})
    const head = el('div', 'q-head')
    head.append(el('span', 'row-title grow', q.title))
    if (!ans && state.openQ !== q.id) head.append(link('開く', () => { state.openQ = q.id; render() }))
    li.append(head)
    const meta = el('div', 'row-meta')
    meta.append(featureLink(q.fields.feature), sep(), el('span', '', `${q.fields.asked}・出どころ：${q.fields.from}`))
    li.append(meta)
    if (ans) {
      const opt = options.find(o => o.key === ans.key)
      const a = el('div', 'answered')
      a.append(chip(`決めた：${opt ? opt.label : ans.key}`, 'ok'), el('span', 'muted', `${ans.at}・阿部`))
      if (ans.decision) {
        a.append(sep(), el('span', 'muted', '入ったところ'), decisionLink(ans.decision))
        const plan = state.plans.find(p => p.fields.from_decision === ans.decision)
        if (plan) a.append(el('span', 'muted', '・これから「'), link(plan.title, () => openFeature(plan.fields.feature, 'plans', plan.id)), el('span', 'muted', '」'))
        const area = areaOf(F(q.fields.feature))
        if (area) a.append(sep(), link('話題のファイル', () => call('ui.open', { target: 'file', path: area.fields.topic })))
      }
      li.append(a, el('p', 'why', `なぜ：${ans.why}`))
      return li
    }
    if (state.openQ !== q.id) return li
    const body = el('div', 'q-body')
    body.append(el('p', 'bg', q.fields.background))
    const opts = el('div', 'opts')
    opts.setAttribute('role', 'radiogroup')
    opts.setAttribute('aria-label', '選べること')
    const picked = state.pick[q.id] || null
    for (const o of options) {
      const b = el('button', 'opt')
      b.type = 'button'
      b.setAttribute('role', 'radio')
      b.setAttribute('aria-checked', String(picked === o.key))
      b.setAttribute('aria-label', o.label)
      b.append(el('span', 'ring'), el('span', 'lbl', o.label), el('span', 'eff', o.effect))
      b.append(o.key === rec.key ? chip('AI のおすすめ', 'ai') : el('span'))
      b.addEventListener('click', () => {
        state.pick[q.id] = o.key
        if (state.why[q.id] === undefined) state.why[q.id] = o.key === rec.key ? rec.why : ''
        render()
      })
      opts.append(b)
    }
    body.append(opts)
    const note = el('div', 'ai-note')
    const recOpt = options.find(o => o.key === rec.key)
    note.append(el('span', 'ai-head', `AI のおすすめ：${recOpt ? recOpt.label : ''}`), el('span', '', rec.why))
    body.append(note)
    if (isDecider()) {
      const foot = el('div', 'decide-foot')
      const field = el('label', 'field')
      const ta = el('textarea', 'input')
      ta.rows = 2
      ta.value = state.why[q.id] ?? ''
      ta.placeholder = '選んだら、なぜを一言（決めたことに残ります）'
      ta.addEventListener('input', () => { state.why[q.id] = ta.value })
      field.append(el('span', '', 'なぜ（決めたことに残る）'), ta)
      const go2 = btn('これで決める', 'btn-primary', async () => {
        const a = await call('records.act', { recordId: q.id, action: `answer_${picked}`, expectedVersion: q.version, note: (state.why[q.id] || '').trim() })
        if (a.ok) { state.focusId = q.id; await reload() }
      })
      if (!picked || !(state.why[q.id] || '').trim()) go2.disabled = true
      foot.append(field, go2)
      body.append(foot)
    } else body.append(el('p', 'small muted', '決めるのは阿部さんです。ここではアイデアや意見を足せます。'))
    li.append(body)
    return li
  }

  // ---- 機能の地図 ----
  function mapView(col) {
    col.append(el('p', 'lead', 'ACB の今の機能を、分野ごとに並べています。開くと、その機能の今の動き・決めたこと・経緯・これから・アイデアまでたどれます。'))
    const map = el('div', 'map')
    for (const a of state.areas) {
      const box = el('section', 'area')
      box.setAttribute('aria-label', a.title)
      const head = el('div', 'area-head')
      head.append(el('h2', 'area-name', a.title), el('span', 'small muted grow', a.fields.line), link('話題のファイル', () => call('ui.open', { target: 'file', path: a.fields.topic }), 'small'))
      box.append(head)
      for (const f of state.features.filter(x => x.fields.area === a.id)) {
        const row = el('div', `feat ${state.focusId === f.id ? 'is-focus' : ''}`.trim())
        row.dataset.id = f.id
        const name = el('span', 'row')
        name.append(link(f.title, () => openFeature(f.id)))
        const fresh = [...byFeature(state.decisions, f.id), ...byFeature(state.plans, f.id), ...byFeature(state.ideas, f.id)].some(r => r.fields.is_new)
        if (fresh) name.append(chip('前に見てから変わった', 'info'))
        const n = [byFeature(state.decisions, f.id).length, byFeature(state.plans, f.id).length, byFeature(state.ideas, f.id).filter(i => i.fields.state === 'open').length, byFeature(state.work, f.id).length]
        const words = ['決めたこと', 'これから', 'アイデア', 'PR'].map((w, k) => n[k] ? `${w} ${n[k]}` : '').filter(Boolean).join('・')
        row.append(name, el('span', 'counts', words), el('span', 'line', f.fields.line))
        box.append(row)
      }
      map.append(box)
    }
    col.append(map)
  }

  // ---- 機能のページ ----
  function featureView(col) {
    const f = F(state.featureId)
    if (!f) { col.append(el('p', 'empty', '見つかりません')); return }
    const area = areaOf(f)
    const crumb = el('nav', 'crumb')
    crumb.setAttribute('aria-label', 'いる場所')
    crumb.append(link('機能の地図', () => go('map', f.id)), el('span', 'sep', '›'), el('span', '', area ? area.title : ''), el('span', 'sep', '›'), el('strong', '', f.title))
    const top = el('div', 'group')
    top.append(el('h2', 'f-title', f.title), el('p', 'muted', f.fields.line))

    const decs = byFeature(state.decisions, f.id)
    const hist = byFeature(state.history, f.id)
    const plans = byFeature(state.plans, f.id)
    const ideas = byFeature(state.ideas, f.id)
    const works = byFeature(state.work, f.id)
    const toc = el('nav', 'toc')
    toc.setAttribute('aria-label', 'この機能の中')
    for (const [id, label, n] of [['now', '今どう動くか'], ['decided', '決めたこと', decs.length], ['history', '経緯', hist.length], ['plans', 'これから', plans.length], ['ideas', 'アイデア', ideas.filter(i => i.fields.state === 'open').length], ['work', '開いている作業', works.length]]) {
      const s = el('span')
      s.append(link(label, () => go('feature', f.id, id)))
      if (n !== undefined) s.append(el('span', 'n', n))
      toc.append(s)
    }
    // The place and the sections stay in view while reading down the page.
    const bar = el('div', 'f-bar')
    bar.append(crumb, toc)
    col.append(bar, top)

    // 今どう動くか
    const now = json(f.fields.now, [])
    const gNow = group('今どう動くか', 'now', null)
    const tag = chip(`コードから AI が要約${f.fields.summarized_at ? `（${f.fields.summarized_at}）` : ''}・正本はコード`, 'ai')
    gNow.querySelector('.group-title').append(tag)
    if (now.length) {
      const ul = el('ul', 'now-list')
      now.forEach(t => ul.append(el('li', '', t)))
      gNow.append(ul)
      const src = el('div', 'sources')
      for (const s of json(f.fields.sources, [])) {
        const r = el('div', 'src')
        r.append(el('span', 'subtle', s.kind === 'test' ? '守るテスト' : '正本'), link(s.label, () => call('code.open', { path: s.path, label: s.label })))
        src.append(r)
      }
      gNow.append(src)
    } else gNow.append(el('p', 'empty', 'まだ要約していません。次の PR がマージされたとき、AI が下書きします。'))
    col.append(gNow)

    // 決めたこと（新しい順）
    const gDec = group('決めたこと', 'decided', area ? link(`話題のファイル（${area.title}.md）`, () => call('ui.open', { target: 'file', path: area.fields.topic })) : null)
    const ulD = el('ul', 'rows')
    for (const d of [...decs].reverse()) {
      const li = el('li', state.focusId === d.id || d.fields.is_new ? 'is-focus' : '')
      li.dataset.id = d.id
      const t = el('div', 'row-top')
      t.append(el('span', 'num', d.fields.num), el('span', 'dec-text grow', d.title))
      if (d.fields.is_new) t.append(chip('新しく決めた', 'info'))
      li.append(t)
      const why = el('p', 'why'); why.append(el('b', '', 'なぜ'), document.createTextNode(d.fields.why)); li.append(why)
      const rep = json(d.fields.replaces, null)
      if (rep) {
        const r = el('p', 'replaced')
        r.append(document.createTextNode(`置き換えた：${rep.num} `), el('s', '', rep.text), document.createTextNode(`（${rep.date}）`))
        li.append(r)
      }
      const meta = el('div', 'row-meta')
      meta.append(el('span', '', `${d.fields.date}・${d.fields.by}`), sep())
      meta.append(d.fields.test ? el('span', '', `守るテスト：${d.fields.test}`) : chip('守るテストなし（これから）', 'warn'))
      const h = hist.find(x => x.fields.decision === d.id)
      if (h) { meta.append(sep()); meta.append(link('経緯で見る', () => go('feature', f.id, 'history', h.id))) }
      li.append(meta)
      ulD.append(li)
    }
    if (!decs.length) ulD.append(el('li', 'empty', 'まだありません'))
    gDec.append(ulD)
    col.append(gDec)

    // 経緯（古い順）
    const gH = group('経緯', 'history', '作った・決めた・見つかった・直している')
    const tl = el('ol', 'timeline')
    for (const h of hist) {
      const li = el('li', `tl k-${h.fields.kind} ${state.focusId === h.id || h.fields.is_new ? 'is-focus' : ''}`.trim())
      li.dataset.id = h.id
      const rail = el('span', 'rail'); rail.append(el('span', 'pip'))
      const body = el('div', 'tl-body')
      const k = KIND[h.fields.kind]
      const line = el('div', 'row')
      line.append(chip(k[0], k[1]), el('span', 'txt grow', h.title))
      body.append(line)
      const meta = el('div', 'row-meta')
      if (h.fields.pr) meta.append(prLink(h.fields.pr))
      if (h.fields.decision) { if (h.fields.pr) meta.append(sep()); meta.append(decisionLink(h.fields.decision)) }
      if (meta.childNodes.length) body.append(meta)
      li.append(el('span', 'date', h.fields.date), rail, body)
      tl.append(li)
    }
    if (!hist.length) tl.append(el('li', 'empty', 'まだありません'))
    gH.append(tl)
    col.append(gH)

    // これから
    const gP = group('これから', 'plans', '作ると決めたもの')
    const ulP = el('ul', 'rows')
    for (const p of plans) {
      const li = el('li', state.focusId === p.id || p.fields.is_new ? 'is-focus' : '')
      li.dataset.id = p.id
      const t = el('div', 'row-top')
      const st = PLAN[p.fields.status]
      t.append(el('span', 'row-title grow', p.title), chip(st[0], st[1]))
      li.append(t)
      const meta = el('div', 'row-meta')
      if (p.fields.slipped) { const s = el('span'); s.append(el('s', 'subtle', p.fields.slipped), document.createTextNode(` → ${p.fields.when}`)); meta.append(s) } else meta.append(el('span', '', p.fields.when))
      if (p.fields.from_decision) meta.append(sep(), el('span', '', '決めたこと'), decisionLink(p.fields.from_decision))
      if (p.fields.pr) meta.append(sep(), prLink(p.fields.pr))
      li.append(meta)
      ulP.append(li)
    }
    if (!plans.length) ulP.append(el('li', 'empty', 'まだありません'))
    gP.append(ulP)
    col.append(gP)

    // アイデア
    const gI = group('アイデア', 'ideas', 'まだ決めていないもの。だれでも足せます')
    const ulI = el('ul', 'rows')
    for (const i of ideas) {
      const li = el('li', `${i.fields.state === 'dropped' ? 'dropped' : ''} ${state.focusId === i.id || i.fields.is_new ? 'is-focus' : ''}`.trim())
      li.dataset.id = i.id
      const t = el('div', 'row-top')
      t.append(el('span', 'row-title grow', i.title))
      if (i.fields.state === 'dropped') t.append(chip('やめた', ''))
      if (i.fields.state === 'promoted') t.append(chip('これからにした', 'ok'))
      li.append(t)
      const meta = el('div', 'row-meta')
      meta.append(el('span', '', `${i.fields.by}・${i.fields.date}`))
      if (i.fields.reason) meta.append(sep(), el('span', '', `理由：${i.fields.reason}`))
      if (i.fields.state === 'open' && isDecider()) {
        meta.append(sep(), link('これからにする', () => act(i, 'promote', '')), sep(), link('やめる（理由を書く）', () => { state.dropOpen = i.id; state.dropText = ''; render() }))
      }
      li.append(meta)
      if (state.dropOpen === i.id) {
        const row = el('div', 'idea-add')
        const inp = el('input', 'input')
        inp.placeholder = 'やめる理由（アイデアの下に残ります）'
        inp.addEventListener('input', () => { state.dropText = inp.value })
        row.append(inp, btn('やめる', '', () => { if (state.dropText.trim()) act(i, 'drop', state.dropText.trim()) }))
        li.append(row)
      }
      ulI.append(li)
    }
    gI.append(ulI)
    const add = el('div', 'idea-add')
    const ta = el('textarea', 'input')
    ta.rows = 1
    ta.placeholder = 'アイデアを足す（ふだんの言葉で。決まっていなくて大丈夫です）'
    ta.setAttribute('aria-label', 'アイデア')
    ta.value = state.ideaText
    ta.addEventListener('input', () => { state.ideaText = ta.value })
    add.append(ta, btn('足す', 'btn-primary', async () => {
      if (!state.ideaText.trim()) return
      const a = await call('records.create', { type: 'idea', fields: { feature: f.id, text: state.ideaText.trim() } })
      if (a.ok) { state.ideaText = ''; state.focusId = a.data.recordId; await reload() }
    }))
    gI.append(add)
    col.append(gI)

    // 開いている作業
    const gW = group('開いている作業', 'work', 'GitHub の写し')
    const ulW = el('ul', 'rows')
    for (const w of works) {
      const li = el('li', state.focusId === w.id ? 'is-focus' : '')
      li.dataset.id = w.id
      const t = el('div', 'row-top')
      const st = WORK[w.fields.state]
      t.append(el('span', 'pr', `#${w.fields.pr}`), el('span', 'row-title grow', w.title), chip(st[0], st[2]))
      if (st[1]) t.append(chip(st[1], w.fields.state === 'failing' ? 'danger' : 'ok'))
      li.append(t)
      if (w.fields.note) li.append(el('p', 'row-sub', w.fields.note))
      ulW.append(li)
    }
    if (!works.length) ulW.append(el('li', 'empty', '開いている PR はありません'))
    gW.append(ulW)
    col.append(gW)
  }

  async function act(rec, action, note) {
    const a = await call('records.act', { recordId: rec.id, action, expectedVersion: rec.version, note })
    state.dropOpen = null
    if (a.ok) await reload()
    else { state.banner = { kind: 'info', text: 'この見本では、アイデアを決める操作はまだ動きません（型の操作の案です）。' }; render() }
  }

  // ---- 探す ----
  function marked(text) {
    const words = state.query.split(/[\s\u3000]+/).filter(Boolean)
    const alt = { 返信: ['返信', '返事'], 返事: ['返事', '返信'], 見える: ['見える', '見え', '見せ', '見る'] }
    const all = words.flatMap(w => alt[w] || [w]).sort((a, b) => b.length - a.length)
    const span = el('span')
    let rest = text
    while (rest) {
      let best = null
      for (const w of all) { const i = rest.indexOf(w); if (i >= 0 && (!best || i < best.i)) best = { i, w } }
      if (!best) { span.append(document.createTextNode(rest)); break }
      span.append(document.createTextNode(rest.slice(0, best.i)), el('mark', '', best.w))
      rest = rest.slice(best.i + best.w.length)
    }
    return span
  }

  function searchView(col) {
    const hits = state.hits || []
    col.append(el('p', 'lead', `「${state.query}」— 機能・決めたこと・経緯・作業・アイデアから ${hits.length}件。「返信」と「返事」、「見える」と「見せる」は同じ言葉として探しています。`))
    const KINDS = [['decision', '決めたこと'], ['history', '経緯'], ['work', '作業（PR）'], ['feature', '機能'], ['idea', 'アイデア']]
    for (const [k, label] of KINDS) {
      const list = hits.filter(h => h.kind === k)
      if (!list.length) continue
      const g = group(label, null, `${list.length}件`)
      const ul = el('ul', 'rows')
      for (const h of list) {
        const li = el('li')
        const t = el('div', 'row-top')
        const title = el('span', 'row-title grow'); title.append(marked(h.title))
        t.append(title)
        if (h.date) t.append(el('span', 'date', h.date))
        li.append(t)
        if (h.sub) { const s = el('p', 'row-sub'); s.append(marked(h.sub)); li.append(s) }
        const meta = el('div', 'row-meta')
        const section = { decision: 'decided', history: 'history', work: 'work', idea: 'ideas', feature: null }[k]
        meta.append(featureLink(h.feature, section, k === 'feature' ? null : h.id))
        li.append(meta)
        ul.append(li)
      }
      g.append(ul)
      col.append(g)
    }
    if (!hits.length) col.append(el('p', 'empty', '見つかりませんでした。言葉を変えて探してください。'))
  }

  // ---- 最近変わったこと ----
  function recentView(col) {
    col.append(el('p', 'lead', `前に見た ${state.me ? state.me.lastSeen : ''} から変わったことです。AI がマージされた PR や点検から経緯の下書きを作り、人が確かめてから地図に入ります。`))
    if (state.drafts.length) {
      const g = group('AI の下書き（確かめてください）', 'drafts', `${state.drafts.length}件`)
      for (const d of state.drafts) {
        const box = el('div', 'draft-box')
        box.dataset.id = d.id
        const head = el('div', 'row-meta')
        head.append(chip('AI の下書き', 'ai'), el('span', '', `${d.fields.from} から`), sep(), el('span', '', '入れる先：'), featureLink(d.fields.feature, 'history'), el('span', '', '› 経緯'))
        const k = KIND[d.fields.kind]
        const line = el('div', 'row')
        line.append(el('span', 'date', d.fields.date), chip(k[0], k[1]), el('span', 'grow', d.title))
        const meta = el('div', 'row-meta')
        if (d.fields.pr) meta.append(prLink(d.fields.pr))
        if (d.fields.decision) meta.append(decisionLink(d.fields.decision))
        const actions = el('div', 'row')
        actions.append(btn('確かめた・入れる', 'btn-primary', () => act(d, 'confirm', '')), btn('捨てる', '', () => act(d, 'drop', '')))
        box.append(head, line, meta, actions)
        g.append(box)
      }
      col.append(g)
    }
    const g = group('変わったこと', 'changes', `${state.changes.length}件`)
    const ul = el('ul', 'rows')
    const KC = { decided: ['決めた', 'info'], released: ['入った', 'ok'], found: ['見つかった', 'warn'], idea: ['アイデア', ''], draft: ['下書き', 'ai'] }
    const sorted = [...state.changes].sort((a, b) => b.fields.at.localeCompare(a.fields.at))
    for (const c of sorted) {
      const li = el('li')
      const r = el('div', 'change-row')
      const kc = KC[c.fields.kind]
      const k = el('span'); k.append(chip(kc[0], kc[1]))
      r.append(el('span', 'date', c.fields.at.split(' ')[1]), k, el('span', '', c.title))
      li.append(r)
      const meta = el('div', 'row-meta')
      meta.style.paddingLeft = '148px'
      const ref = json(c.fields.ref, {})
      meta.append(featureLink(c.fields.feature, ref.decision ? 'decided' : ref.idea ? 'ideas' : 'history', ref.decision || ref.idea || ref.history || null))
      if (ref.pr) meta.append(sep(), prLink(ref.pr))
      li.append(meta)
      ul.append(li)
    }
    g.append(ul)
    col.append(g)
  }

  window.acb.ready.then(async () => { await load(); render(); void watch() })
})()
