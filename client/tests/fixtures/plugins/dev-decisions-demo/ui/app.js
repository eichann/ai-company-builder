// 「開発の決定」の画面（見本）. Everything it shows comes through the bridge (window.acb):
//   today's ops   records.query (dev_change, dev_finding), records.get, records.act, ui.open
//   PROPOSED ops  files.list, files.read (the declared folder only), files.applyApproved, changes.next, consult.open
// The topic files are the source of the rules: the screen reads them and never keeps a copy. It approves nothing
// itself: a rule change is approved on the core's approval card, which this screen only opens.
(() => {
  const FOLDER = 'AI戦略推進/projects/ACB開発'
  const state = { view: 'topic', topicPath: null, changeId: null, seq: 0, banner: null, focusKey: '', files: [], topics: {}, changes: [], findings: [], check: null, busy: false, error: null }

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
  const json = v => { try { return JSON.parse(v || '[]') } catch { return [] } }
  const call = (op, args) => window.acb.call(op, args)

  const KIND = { add: '追加', replace: '置き換え', wording: '言い回し' }
  const STATE = { draft: '下書き', review: '確認待ち', approved: '承認済み・未反映', applied: '反映済み' }
  const STATE_TONE = { draft: '', review: 'awaiting', approved: 'info', applied: 'ok' }
  const FIND_KIND = { missing_test: 'テストが見つからない', contradiction: '決まりの食い違い', stale_plan: '古い「これから」' }
  const FIND_TONE = { missing_test: 'danger', contradiction: 'warn', stale_plan: '' }
  const OPEN_FINDING = s => s === 'open' || s === 'fixing' || s === 'hold'

  // ---- reading ----
  async function load() {
    const list = await call('files.list', { path: `${FOLDER}/決定` })
    state.files = list.ok ? list.data.files : []
    const reads = await Promise.all(state.files.map(f => call('files.read', { path: f.path })))
    state.topics = {}
    state.files.forEach((f, i) => { if (reads[i].ok) state.topics[f.path] = { ...window.readTopicFile(reads[i].data.text), version: reads[i].data.version, path: f.path } })
    if (!state.topicPath && state.files[0]) state.topicPath = state.files[0].path
    const [changes, findings, check] = await Promise.all([
      call('records.query', { type: 'dev_change', limit: 100 }),
      call('records.query', { type: 'dev_finding', limit: 100 }),
      call('files.read', { path: `${FOLDER}/点検/最新.md` }),
    ])
    state.changes = changes.ok ? changes.data.records : []
    state.findings = findings.ok ? findings.data.records : []
    state.check = check.ok ? readCheck(check.data.text) : null
  }
  function readCheck(text) {
    const c = { couldNot: [] }
    for (const line of text.split('\n')) {
      const m = /^- (.+?)：(.+)$/.exec(line)
      if (!m) continue
      if (m[1] === '点検できなかった範囲') c.couldNot.push(m[2]); else c[m[1]] = m[2]
    }
    return c
  }
  const labelOf = key => (state.changes.find(c => c.fields.topic === key) || state.findings.find(f => f.fields.topic === key) || { fields: {} }).fields.topic_label || key
  const topicOfLabel = label => Object.values(state.topics).find(t => t.name === label)

  /** A rule's test state: the file says tested / planned / none; an open 「見つからない」 finding wins over tested. */
  function keepOf(rule) {
    if (rule.keep !== 'tested') return rule.keep
    const missing = state.findings.some(f => f.fields.kind === 'missing_test' && OPEN_FINDING(f.state) && json(f.fields.rule_ids).includes(rule.id))
    return missing ? 'missing' : 'tested'
  }
  const KEEP = { tested: ['テストあり', 'ok'], missing: ['見つからない', 'danger'], planned: ['これから', 'info'], none: ['テストにしない', ''] }

  async function reload() { await load(); render() }

  async function watch() {
    for (;;) {
      const a = await call('changes.next', { since: state.seq })
      if (!a.ok) { await new Promise(r => setTimeout(r, 3000)); continue }
      if (a.data.seq !== state.seq) {
        state.seq = a.data.seq
        state.banner = a.data.banner
        await load()
        // Demo only: follow the story to the screen it is about.
        const key = JSON.stringify(a.data.focus)
        if (key !== state.focusKey) {
          state.focusKey = key
          const f = a.data.focus
          if (f.view === 'topic') { const t = topicOfLabel(labelOfTopicKey(f.id)); if (t) state.topicPath = t.path }
          if (f.view === 'change') state.changeId = f.id
          state.view = f.view
        }
        render()
      }
    }
  }
  const TOPIC_LABELS = { mail: 'メールと連絡', visibility: '見え方と権限', plugin: 'プラグインとFDE', dev: '開発の進め方', chat: 'チャットととまり', meetings: '会議と記録', money: 'お金と承認', app: 'アプリと配布' }
  const labelOfTopicKey = key => TOPIC_LABELS[key] || labelOf(key)

  // ---- drawing ----
  function render() {
    const app = document.getElementById('app')
    app.removeAttribute('aria-busy')
    const main = el('section', 'main')
    main.setAttribute('aria-label', '中身')
    if (state.view === 'topic') topicView(main)
    else if (state.view === 'board') boardView(main)
    else if (state.view === 'change') changeView(main)
    else checkView(main)
    const body = el('div', 'body')
    body.append(side(), main)
    app.replaceChildren(header(), body)
  }

  function header() {
    const h = el('header', 'top')
    const left = el('div', 'row')
    left.append(el('h1', 'page-title', '開発の決定'), el('span', 'muted small', 'ACB開発 ・ 決まりの正本はコードとテスト'))
    const nav = el('nav', 'nav')
    nav.setAttribute('aria-label', '見るもの')
    const openChanges = state.changes.filter(c => c.state !== 'applied').length
    const openFindings = state.findings.filter(f => OPEN_FINDING(f.state)).length
    const items = [['topic', '話題', null], ['board', '変更届', openChanges], ['check', '点検', openFindings]]
    for (const [view, label, n] of items) {
      const b = el('button', state.view === view || (view === 'board' && state.view === 'change') ? 'is-on' : '')
      b.type = 'button'
      b.append(el('span', '', label))
      if (n) b.append(el('span', `count ${view === 'check' ? 'count-warn' : ''}`, n))
      b.addEventListener('click', () => { state.view = view; render() })
      nav.append(b)
    }
    h.append(left, nav)
    if (state.banner) {
      const b = el('div', `banner banner-${state.banner.kind}`)
      b.setAttribute('role', 'status')
      b.append(el('span', 'dot'), el('span', 'clip', state.banner.text))
      h.append(b)
    }
    return h
  }

  function side() {
    const s = el('aside', 'side')
    s.setAttribute('aria-label', '話題')
    const head = el('div', 'side-head')
    head.append(el('span', '', '話題'), el('span', '', `${Object.keys(state.topics).length}`))
    s.append(head)
    for (const f of state.files) {
      const t = state.topics[f.path]
      if (!t) continue
      const counts = { tested: 0, missing: 0, planned: 0, none: 0 }
      t.rules.forEach(r => { counts[keepOf(r)] += 1 })
      const open = state.changes.filter(c => c.fields.topic_label === t.name && c.state !== 'applied').length
      const finds = state.findings.filter(x => x.fields.topic_label === t.name && OPEN_FINDING(x.state)).length
      const row = el('button', `topic-row ${state.view === 'topic' && state.topicPath === t.path ? 'is-on' : ''}`)
      row.type = 'button'
      const top = el('div', 'row')
      top.append(el('span', 'topic-name grow clip', t.name))
      if (finds) top.append(chip(`指摘 ${finds}`, 'warn'))
      if (open) top.append(chip(`届け ${open}`, 'awaiting'))
      const bar = el('div', 'health')
      bar.setAttribute('aria-hidden', 'true')
      const total = Math.max(1, t.rules.length)
      for (const k of ['tested', 'missing', 'planned', 'none']) if (counts[k]) { const sp = el('span', `h-${k}`); sp.style.width = `${(counts[k] / total) * 100}%`; bar.append(sp) }
      const meta = el('div', 'topic-meta')
      meta.append(el('span', '', `決まり ${t.rules.length}`))
      if (counts.missing) meta.append(el('span', '', `見つからない ${counts.missing}`))
      if (counts.planned) meta.append(el('span', '', `これから ${counts.planned}`))
      row.append(top, bar, meta)
      row.addEventListener('click', () => { state.view = 'topic'; state.topicPath = t.path; render() })
      s.append(row)
    }
    const foot = el('div', 'side-foot')
    foot.append(el('div', '', state.check ? `最終点検 ${state.check['点検した日']}` : '点検はまだです'))
    const legend = el('div', 'legend')
    for (const [k, label] of [['tested', 'テストあり'], ['missing', '見つからない'], ['planned', 'これから'], ['none', 'テストにしない']]) { const x = el('span'); x.append(el('i', `h-${k}`), document.createTextNode(label)); legend.append(x) }
    foot.append(legend)
    s.append(foot)
    return s
  }

  // ---- 話題 ----
  function topicView(main) {
    const t = state.topics[state.topicPath]
    if (!t) { main.append(el('p', 'muted', '話題のファイルを読めませんでした。')); return }
    const head = el('div', 'head')
    const left = el('div', 'grow')
    left.append(el('h2', 'title', t.name))
    const sub = el('div', 'sub')
    sub.append(el('span', 'mono', t.path.replace(`${FOLDER}/`, '')), chip(`版 ${t.version}`))
    left.append(sub)
    head.append(left, btn('ファイルを開く', '', () => call('ui.open', { target: 'file', path: t.path })))
    main.append(head)

    const changes = state.changes.filter(c => c.fields.topic_label === t.name && c.state !== 'applied')
    if (changes.length) {
      const r = el('div', 'row small')
      r.append(el('span', 'muted', 'この話題の変更届：'))
      for (const c of changes) r.append(link(`${c.fields.number} ${c.title}（${STATE[c.state]}）`, () => openChange(c.id)))
      main.append(r)
    }

    const sec = el('section', 'sec')
    const st = el('h3', 'sec-title', '今の決まり')
    st.append(el('span', 'note', 'ファイルの「今の決まり」をそのまま並べています。動きの正本はコードです'))
    sec.append(st)
    const table = el('table', 'rules')
    const thead = el('thead'); const hr = el('tr')
    for (const h of ['番号', '決まり', '守っているテスト']) hr.append(el('th', '', h))
    thead.append(hr); table.append(thead)
    const tbody = el('tbody')
    const justApplied = state.changes.find(c => c.state === 'applied' && c.fields.topic_label === t.name && /12\/17 14:2/.test(c.fields.history))
    for (const r of t.rules) {
      const tr = el('tr', justApplied && justApplied.summary.startsWith(r.id) ? 'is-new' : '')
      tr.append(el('td', 'r-id', r.id))
      const td = el('td')
      td.append(el('div', 'r-text', r.text))
      if (t.why[r.id]) td.append(el('div', 'r-why', `なぜ：${t.why[r.id]}`))
      const retired = t.retired.find(x => x.by === r.id)
      if (retired) {
        const line = el('div', 'r-line')
        line.append(chip('置き換え'), el('span', '', `${retired.id}「${retired.text}」を置き換えた（${retired.at}・${retired.change}）`))
        td.append(line)
      }
      const keep = keepOf(r)
      const tt = el('td', 'r-test')
      tt.append(chip(KEEP[keep][0], KEEP[keep][1]))
      if (r.test) tt.append(el('span', 'r-tname', r.test.name), el('span', 'mono', r.test.file))
      else if (r.noTestWhy) tt.append(el('span', 'mono', r.noTestWhy))
      else tt.append(el('span', 'mono', 'テストができたら名前をここに書く'))
      tr.append(td, tt)
      tbody.append(tr)
    }
    table.append(tbody)
    sec.append(table)
    main.append(sec)

    if (t.retired.length) {
      const ls = el('section', 'sec')
      ls.append(el('h3', 'sec-title', '置き換えの系譜'))
      const box = el('div', 'lineage')
      for (const x of t.retired) {
        const now = t.rules.find(r => r.id === x.by)
        const row = el('div', 'lin')
        row.append(el('span', 'mono lin-old', x.id), el('span', 'lin-old', x.text), el('span', 'muted', '→'), el('span', '', `${x.by} ${now ? now.text : ''}`))
        const meta = el('div', 'note')
        meta.style.gridColumn = '1 / -1'
        meta.append(document.createTextNode(`${x.at} ・ `))
        const ch = state.changes.find(c => c.fields.number === x.change)
        meta.append(ch ? link(`変更届 ${x.change}`, () => openChange(ch.id)) : document.createTextNode(x.change))
        meta.append(document.createTextNode(' ・ 前の文はファイルの履歴に残っています'))
        row.append(meta)
        box.append(row)
      }
      ls.append(box)
      main.append(ls)
    }

    const two = el('div', 'two')
    const plans = el('section', 'sec')
    plans.append(el('h3', 'sec-title', 'これから'))
    const pl = el('ul', 'plain-list')
    const stale = state.findings.filter(f => f.fields.kind === 'stale_plan' && OPEN_FINDING(f.state) && f.fields.topic_label === t.name)
    for (const p of t.plans) {
      const li = el('li', '', p)
      if (stale.length && /下書き/.test(p)) { li.append(document.createTextNode(' ')); li.append(chip(`もうできている（${stale[0].fields.number}）`, 'warn')) }
      pl.append(li)
    }
    if (!t.plans.length) pl.append(el('li', 'muted', 'なし'))
    plans.append(pl)
    const dropped = el('section', 'sec')
    dropped.append(el('h3', 'sec-title', '捨てた案'))
    const dl = el('ul', 'plain-list')
    for (const d of t.dropped) dl.append(el('li', 'small', d))
    if (!t.dropped.length) dl.append(el('li', 'muted', 'なし'))
    dropped.append(dl)
    two.append(plans, dropped)
    main.append(two)
  }

  // ---- 変更届のボード ----
  function boardView(main) {
    const head = el('div', 'head')
    const left = el('div', 'grow')
    left.append(el('h2', 'title', '変更届'))
    left.append(el('p', 'note', '決まりを変える届けは、1件ずつ本体の承認カードで。言い回しだけの届けは、週に1回まとめて。'))
    head.append(left)
    main.append(head)
    const board = el('div', 'board')
    for (const s of ['draft', 'review', 'approved', 'applied']) {
      const items = state.changes.filter(c => c.state === s)
      const col = el('section', 'col')
      col.setAttribute('aria-label', STATE[s])
      const ch = el('div', 'col-head')
      ch.append(el('span', 'grow', s === 'applied' ? '反映済み（今週）' : STATE[s]), el('span', 'count', items.length))
      col.append(ch)
      const wording = items.filter(c => c.fields.kind === 'wording')
      for (const c of items.filter(x => x.fields.kind !== 'wording')) col.append(card(c))
      if (wording.length && s === 'review') col.append(wordingGroup(wording))
      else for (const c of wording) col.append(card(c))
      if (!items.length) col.append(el('p', 'note pad', 'なし'))
      board.append(col)
    }
    main.append(board)
  }
  function card(c) {
    const b = el('button', `card ${c.fields.writing ? 'is-writing' : ''}`)
    b.type = 'button'
    const top = el('div', 'row')
    top.append(el('span', 'mono', c.fields.number), chip(KIND[c.fields.kind]))
    if (c.fields.writing) top.append(chip('AI が書いています', 'ai'))
    b.append(top, el('div', 'card-title', c.title), el('div', 'small muted', `${c.fields.topic_label} ・ ${c.summary}`))
    if (c.fields.sent_back) b.append(el('div', 'small', `差し戻し：${c.fields.sent_back}`))
    const meta = el('div', 'caption subtle', `${c.fields.by} ・ ${c.fields.at}`)
    b.append(meta)
    if (c.fields.sent_back) b.prepend(chip('差し戻し', 'warn'))
    b.addEventListener('click', () => openChange(c.id))
    return b
  }
  function wordingGroup(items) {
    const g = el('div', 'group')
    const t = el('div', 'row')
    t.append(el('strong', 'grow', `今週の言い回し ${items.length}件`), chip(KIND.wording))
    g.append(t, el('div', 'note', '決まりは変わりません。差分を見て、まとめて承認できます。'))
    const ul = el('ul')
    for (const c of items) {
      const li = el('li')
      li.append(el('span', 'mono', c.fields.number))
      li.append(link(`${c.fields.topic_label}：${c.title}`, () => openChange(c.id)))
      ul.append(li)
    }
    g.append(ul)
    const b = btn(`${items.length}件をまとめて承認`, '', async () => {
      b.disabled = true
      for (const c of items) await call('records.act', { recordId: c.id, action: 'approve_wording', expectedVersion: c.version, decision: { basis: 'weekly_wording' } })
    })
    g.append(b)
    return g
  }
  function openChange(id) { state.changeId = id; state.view = 'change'; render() }

  // ---- 変更届（GitHub の PR のような1枚）----
  function changeView(main) {
    const c = state.changes.find(x => x.id === state.changeId)
    if (!c) { main.append(el('p', 'muted', '変更届が見つかりません。')); return }
    main.append(link('← 変更届の一覧', () => { state.view = 'board'; render() }))
    const head = el('div', 'head')
    const left = el('div', 'grow')
    const tl = el('div', 'row')
    tl.append(el('span', 'mono', c.fields.number), chip(KIND[c.fields.kind]), chip(STATE[c.state], STATE_TONE[c.state]))
    if (c.fields.writing) tl.append(chip('AI が書いています', 'ai'))
    left.append(tl, el('h2', 'title', c.title))
    const sub = el('div', 'sub')
    sub.append(el('span', '', `${c.fields.topic_label} ・ ${c.summary} ・ ${c.fields.by} ・ ${c.fields.at}`))
    left.append(sub)
    head.append(left)
    main.append(head)

    const steps = el('div', 'steps')
    const order = ['draft', 'review', 'approved', 'applied']
    const at = order.indexOf(c.state)
    order.forEach((s, i) => {
      if (i) steps.append(el('span', '', '→'))
      steps.append(el('span', i === at ? 'on' : i < at ? 'done' : '', STATE[s]))
    })
    main.append(steps)
    if (c.fields.sent_back) main.append(el('p', 'small', `差し戻しの理由：${c.fields.sent_back}`))

    const pr = el('div', 'pr')
    const diff = el('section', 'diff')
    diff.setAttribute('aria-label', '話題のファイルの差分')
    const dh = el('div', 'diff-head')
    const topic = topicOfLabel(c.fields.topic_label)
    dh.append(el('span', 'mono grow', `決定/${c.fields.topic_label}.md`), chip(`元の版 ${c.fields.base_version}`))
    if (c.state === 'approved' && topic) dh.append(chip(topic.version === c.fields.base_version ? `今の版も ${topic.version}（同じ）` : `今の版 ${topic.version}（変わった）`, topic.version === c.fields.base_version ? 'ok' : 'danger'))
    if (c.fields.applied_version) dh.append(chip(`反映後 ${c.fields.applied_version}`, 'ok'))
    diff.append(dh)
    const dl = el('div', 'dl')
    if (!c.fields.diff) dl.append(el('span', 'd-hunk', 'AI が相談を読み、差分を書いています…'))
    for (const line of String(c.fields.diff || '').split('\n').filter(Boolean)) {
      const p = line.slice(0, 2)
      if (p === '@@') { dl.append(el('span', 'd-hunk', line.slice(3))); continue }
      const cls = p === '+ ' ? 'd-add' : p === '- ' ? 'd-del' : 'd-ctx'
      dl.append(el('span', `sign ${cls}`, p.trim()), el('span', cls, line.slice(2)))
    }
    diff.append(dl)
    pr.append(diff, changeAside(c))
    main.append(pr)
  }

  function changeAside(c) {
    const a = el('aside', 'aside')
    // What the decider does now.
    if (c.state === 'review' && c.fields.kind !== 'wording') {
      const box = el('div', 'box box-awaiting')
      box.append(el('h3', '', '決める人（高橋さん）の番'))
      box.append(el('p', 'small', '承認は本体の承認カードで。カードに出た中身だけが通ります。'))
      box.append(btn('承認のカードを開く', 'btn-primary', () => call('ui.open', { target: 'record', recordId: c.fields.approval_id })))
      a.append(box)
    } else if (c.state === 'approved') {
      const box = el('div', 'box')
      box.append(el('h3', '', '承認済み・まだファイルにはない'))
      const r = el('div', 'row')
      const apply = btn('反映する', 'btn-primary', async () => {
        apply.disabled = true
        const ans = await call('files.applyApproved', { recordId: c.id })
        if (!ans.ok) { state.error = ans.error.message; render() }
      })
      r.append(apply, chip('本体に足す案', 'proposed'))
      box.append(r)
      box.append(el('p', 'small muted', '元の版のままなら、承認された差分だけを当てて、高橋さんの名前で残します。ファイルが変わっていたら止めて、差分を作り直します。'))
      box.append(el('p', 'caption subtle', '今の本体では：人がファイルを直し、「反映した」を押す（手順は共有のファイルに書けない）'))
      if (state.error) box.append(el('p', 'small', state.error))
      a.append(box)
    } else if (c.state === 'review' && c.fields.kind === 'wording') {
      const box = el('div', 'box')
      box.append(el('h3', '', '言い回しだけの届け'), el('p', 'small', '週に1回、ボードの「まとめて承認」で通します。'))
      a.append(box)
    }

    const links = el('div', 'box')
    links.append(el('h3', '', 'つながり'))
    const kv = el('div', 'kv')
    if (c.fields.source_title) kv.append(link(c.fields.source_title, () => call('ui.open', { target: 'consultation', recordId: c.fields.source_id })))
    if (c.fields.pr) kv.append(el('span', '', c.fields.pr))
    const tests = json(c.fields.tests)
    for (const t of tests) {
      const r = el('div')
      r.append(chip(t.found ? 'テストあり' : 'まだ無い（これから）', t.found ? 'ok' : 'info'))
      r.append(el('div', 'mono caption muted', `${t.file} › ${t.name}`))
      kv.append(r)
    }
    if (!tests.length && !c.fields.source_title) kv.append(el('span', 'muted', 'なし'))
    links.append(kv)
    a.append(links)

    const hist = el('div', 'box')
    hist.append(el('h3', '', '経緯'))
    const ul = el('ul', 'hist')
    for (const h of json(c.fields.history)) { const li = el('li'); li.append(el('span', 'muted', h.at), el('span', '', h.text)); ul.append(li) }
    hist.append(ul)
    a.append(hist)
    return a
  }

  // ---- 点検 ----
  function checkView(main) {
    const c = state.check || { couldNot: [] }
    const head = el('div', 'head')
    const left = el('div', 'grow')
    left.append(el('h2', 'title', '週の点検'))
    left.append(el('p', 'note', 'AI が毎週、指しているテストがあるか・話題どうしの食い違い・古い「これから」を見ます。直すのは人です。'))
    head.append(left)
    main.append(head)
    const facts = el('dl', 'facts')
    for (const k of ['点検した日', '次の点検', '照らしたテストの一覧', '見た範囲']) {
      const d = el('div'); d.append(el('dt', '', k), el('dd', '', c[k] || '—')); facts.append(d)
    }
    main.append(facts)
    const nc = el('div', 'notcovered')
    nc.append(el('h3', '', '点検できなかった範囲'))
    const ul = el('ul', 'plain-list')
    for (const x of c.couldNot) ul.append(el('li', '', x))
    nc.append(ul)
    main.append(nc)

    const open = state.findings.filter(f => OPEN_FINDING(f.state))
    const sec = el('section', 'sec')
    const st = el('h3', 'sec-title', '指摘')
    st.append(el('span', 'count', open.length))
    sec.append(st)
    if (!open.length) sec.append(el('p', 'note', '開いている指摘はありません。点検できなかった範囲は上のとおりです。'))
    else sec.append(findTable(open, false))
    main.append(sec)
    const done = state.findings.filter(f => !OPEN_FINDING(f.state))
    if (done.length) {
      const d = el('details')
      d.open = state.findings.some(f => f.state === 'resolved' && f.fields.number === 'F-0021')
      d.append(el('summary', '', `解消・問題なしにした指摘（${done.length}）`))
      d.append(findTable(done, true))
      main.append(d)
    }
  }
  function findTable(list, closed) {
    const table = el('table', 'finds')
    const hr = el('tr')
    for (const h of ['番号', '種類', '中身', closed ? 'どうなったか' : '']) hr.append(el('th', '', h))
    const thead = el('thead'); thead.append(hr); table.append(thead)
    const tbody = el('tbody')
    for (const f of list) {
      const tr = el('tr', closed ? 'resolved' : '')
      tr.append(el('td', 'f-no', f.fields.number))
      const k = el('td', 'f-kind'); k.append(chip(FIND_KIND[f.fields.kind], closed ? '' : FIND_TONE[f.fields.kind])); tr.append(k)
      const td = el('td')
      const ids = json(f.fields.rule_ids).join('・')
      td.append(el('div', 'r-text', f.title), el('div', 'r-why', `${f.fields.topic_label} ・ ${ids} ・ ${f.summary}`))
      if (f.state === 'fixing') td.append(el('div', 'r-line', '直しています（相談を始めました）'))
      if (f.state === 'hold') td.append(el('div', 'r-line', '保留'))
      tr.append(td)
      const act = el('td', 'f-act')
      if (closed) act.append(el('span', 'small', f.fields.resolution || (f.state === 'fine' ? '問題なし' : '解消')))
      else {
        const r = el('div', 'row')
        if (f.fields.kind === 'missing_test') r.append(btn('直す相談をする', 'btn-primary', () => fixConsult(f)))
        else if (f.fields.kind === 'contradiction') r.append(btn('相談する', '', () => fixConsult(f)))
        else r.append(btn('言い回しの届けにする', '', () => fixConsult(f)))
        r.append(btn('問題なし', '', () => call('records.act', { recordId: f.id, action: 'mark_fine', expectedVersion: f.version, note: '問題なし（理由は相談に）' })))
        act.append(r)
      }
      tr.append(act)
      tbody.append(tr)
    }
    table.append(tbody)
    return table
  }
  function fixConsult(f) {
    const asks = {
      missing_test: `${json(f.fields.rule_ids).join('・')} を守るテストが見つかりません（${f.fields.number}）。\n${f.summary}\n\n1. 「届いたメールの中身は宛先の本人だけが読める」テストを戻してください。\n2. 返信を1つにまとめる道でも、本人だけになるように直してください。\n3. 直したら PR を作り、次の点検で名前を確かめます。`,
      contradiction: `${f.fields.number}：${f.title}\n${f.summary}\nどちらを例外として書くか、案を2つ出してください。`,
      stale_plan: `${f.fields.number}：${f.title}\n${f.summary}\n「これから」から消す言い回しの届けを作ってください。`,
    }
    call('records.act', { recordId: f.id, action: 'start_fix', expectedVersion: f.version })
    call('consult.open', { recordId: f.id, ask: asks[f.fields.kind] })
  }

  window.acb.ready.then(async () => { await reload(); watch() })
})()
