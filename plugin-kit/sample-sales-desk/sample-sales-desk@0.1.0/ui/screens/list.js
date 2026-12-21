// 案件の一覧: 段階ごとの件数と金額、AI が反映したこと、今日やること、全部の案件。
(() => {
  const { el, icon, button, man, day, time, date, STAGES, stageLabel, CONFIDENCE, app } = window.desk
  const FIELD = { confidence: '確度', next_step: '次のアクション', amount: '金額', close_date: '受注予定日', stage: '段階', next_due: '次のアクションの日' }
  const short = (field, v) => (field === 'amount' ? man(v) : field === 'confidence' ? CONFIDENCE[v] || '—' : field === 'stage' ? stageLabel(v) : /_(?:due|date)$/.test(field) ? day(v) : String(v ?? '—'))

  /** What the AI wrote after a meeting, until the person has opened that deal. */
  function news(state) {
    const by = new Map()
    for (const c of state.news) if (c.by === 'ai' && c.sourceId && !c.undone && !state.seen.has(c.recordId)) by.set(c.recordId, [...(by.get(c.recordId) || []), c])
    return [...by].map(([id, changes]) => {
      const deal = state.deals.find(d => d.id === id)
      return deal && el('section', { class: 'news' },
        el('span', { class: 'news-icon' }, icon('spark')),
        el('div', {},
          el('h2', {}, `${deal.fields.customer}：商談のあとを反映しました（${changes.length}か所）`),
          el('ul', {}, changes.map(c => el('li', {}, el('span', {}, FIELD[c.field]), el('b', {}, `${short(c.field, c.before)} → ${short(c.field, c.after)}`))), el('li', { class: 'news-when' }, `AI が ${time(changes[0].at)} に書きました`))),
        button('変わった所を見る', () => app.open(id, 'after'), { primary: true }))
    })
  }

  function pipeline(state, ui) {
    const most = Math.max(1, ...STAGES.map(([k]) => (state.sums.get(k) || { total: 0 }).total))
    const total = STAGES.reduce((n, [k]) => n + (state.sums.get(k) || { total: 0 }).total, 0)
    return el('section', { class: 'pipeline' },
      el('header', {}, el('h2', {}, '段階ごとの見込み'), el('p', {}, `進めている案件 ${state.deals.length} 件・合わせて ${man(total)}`)),
      el('div', { class: 'stages' }, STAGES.map(([key, label]) => {
        const s = state.sums.get(key) || { count: 0, total: 0 }
        return el('button', { type: 'button', class: 'stage-box', 'aria-pressed': ui.stage === key ? 'true' : 'false', 'aria-label': `${label}の案件だけを見る`, onclick: () => { ui.stage = ui.stage === key ? null : key; app.redraw() } },
          el('span', { class: 'stage-name' }, label), el('span', { class: 'stage-total' }, man(s.total)), el('span', { class: 'stage-count' }, `${s.count} 件`),
          el('i', { class: 'stage-bar' }, el('i', { style: `width:${Math.round(s.total / most * 100)}%` })))
      })))
  }

  /** The viewer's own next steps, the soonest first. */
  function today(state, me) {
    const mine = state.deals.filter(d => d.fields.assignee === me && d.fields.next_step)
    return el('section', { class: 'today' }, el('h2', {}, '今日やること'),
      el('ul', {}, mine.map(d => el('li', {}, el('button', { type: 'button', class: 'today-row', onclick: () => app.open(d.id, 'after') },
        icon(/待つ/.test(d.fields.next_step) ? 'clock' : 'task'),
        el('span', {}, `${d.fields.customer}：${d.fields.next_step}`, el('span', { class: 'today-due' }, `（${day(d.fields.next_due)} まで）`)))))))
  }

  /** What the AI did lately, from the changes it wrote: one line per deal and time. */
  function lately(state) {
    const lines = new Map()
    for (const c of state.news) if (c.by === 'ai' && !c.undone) { const k = `${c.recordId}${c.at}`; lines.set(k, { id: c.recordId, at: c.at, fields: [...((lines.get(k) || {}).fields || []), FIELD[c.field]].filter(Boolean) }) }
    if (!lines.size) return null
    return el('section', { class: 'lately' }, el('h2', {}, 'AI がしたこと'), el('ul', {}, [...lines.values()].slice(0, 4).map(l => {
      const d = state.deals.find(x => x.id === l.id)
      return d ? el('li', {}, el('time', {}, `${date(l.at)} ${time(l.at)}`), el('span', {}, `${d.fields.customer}の${l.fields.join('・')}を直しました`)) : null
    })))
  }

  function table(state, ui) {
    const rows = state.deals.filter(d => !ui.stage || d.fields.stage === ui.stage).sort((a, b) => b.fields.amount - a.fields.amount)
    return el('section', { class: 'deals' },
      el('header', {}, el('h2', {}, ui.stage ? `${stageLabel(ui.stage)}の案件` : '進めている案件'), ui.stage ? button('全部の段階を見る', () => { ui.stage = null; app.redraw() }, { quiet: true }) : null),
      el('ul', {}, rows.map(d => el('li', {}, el('button', { type: 'button', class: 'deal-row', 'aria-label': d.title, onclick: () => app.open(d.id, 'after') },
        el('span', { class: 'deal-name' }, el('b', {}, d.fields.customer), el('span', {}, d.fields.purpose)),
        el('span', { class: 'deal-stage' }, stageLabel(d.fields.stage)),
        el('span', { class: 'deal-confidence', 'data-level': d.fields.confidence }, CONFIDENCE[d.fields.confidence] || '—'),
        el('span', { class: 'deal-amount' }, man(d.fields.amount)),
        el('span', { class: 'deal-owner' }, app.person(d.fields.assignee)))))))
  }

  window.desk.screen({
    id: 'list', label: '案件の一覧', fields: [],
    render(state, ui) {
      return el('div', { class: 'list' }, news(state), pipeline(state, ui), el('div', { class: 'list-two' }, el('div', { class: 'list-left' }, today(state, state.me), lately(state)), table(state, ui)))
    },
  })
})()
