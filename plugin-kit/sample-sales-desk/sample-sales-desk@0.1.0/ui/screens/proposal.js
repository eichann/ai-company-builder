// 提案書: AI が作るところを見て、聞かれたら答え、できた物をこの画面で読む。直したい段落は、押して右の相談に渡す。
(() => {
  const { el, icon, button, time, date, app } = window.desk
  const STEP = 'write_proposal'
  const HINT = { together: { title: '2部署をまとめて始める', points: ['業務部と営業部が、2月に同時に使い始める', '説明が1回ですむ', '決めることが一度に多い'] }, split: { title: '業務部から、2回に分けて始める', points: ['2月に業務部、4月に営業部', '途中で見直せる', '営業部が使えるのは4月から'] } }

  // An event says what the AI is doing (…ています); once the next one came, it did it. The script uses verbs this fits.
  const did = text => text.replace(/ています$/, 'ました')
  /** What the AI did so far, one line each; the last one is what it does now. */
  function progress(run) {
    const lines = run.events.filter(e => e.kind === 'activity')
    const going = run.state === 'running'
    return el('ol', { class: 'steps' }, lines.map((e, i) => el('li', { 'data-now': going && i === lines.length - 1 }, el('span', { class: 'step-dot' }, going && i === lines.length - 1 ? null : icon('check')), el('span', {}, going && i === lines.length - 1 ? e.text : did(e.text), e.detail ? el('small', {}, e.detail) : null))),
      run.wait ? el('li', { 'data-ask': true }, el('span', { class: 'step-dot' }), el('span', {}, 'あなたの答えを待っています')) : null)
  }

  function making(run) {
    return el('div', { class: 'making' },
      el('section', { class: 'making-log' }, el('h2', {}, run.wait ? 'AI が聞いています' : 'AI が作っています'), progress(run)),
      run.wait
        ? el('section', { class: 'question', 'aria-live': 'polite' }, el('h2', {}, run.wait.question),
          el('div', { class: 'choices' }, run.wait.choices.map(c => { const h = HINT[c.id] || { title: c.label, points: [] }; return el('div', { class: 'choice' }, el('span', { class: 'choice-kind' }, c.label), el('h3', {}, h.title), el('ul', {}, h.points.map(p => el('li', {}, p))), button(`${c.label}で作る`, () => void app.answer(run, c.id), { primary: true })) })))
        : el('div', { class: 'ghost', 'aria-hidden': 'true' }, [70, 0, 96, 92, 60, 0, 94, 88, 97, 40].map(w => el('i', { style: w ? `width:${w}%` : 'height:14px;background:none' }))))
  }

  function block(deal, doc, ui, b) {
    if (b.kind === 'cover') return el('header', { class: 'paper-cover' }, el('p', { class: 'paper-to' }, b.text), el('h2', {}, doc.title), el('p', { class: 'paper-plan' }, b.plan), el('p', { class: 'paper-from' }, b.date, el('br', {}), b.from))
    if (b.kind === 'heading') return el('h3', {}, b.text)
    if (b.kind === 'figures') return el('div', { class: 'paper-figures' }, b.items.map(x => el('div', {}, el('b', {}, x.value), el('span', {}, x.label))))
    if (b.kind === 'schedule') return el('ol', { class: 'paper-schedule' }, b.items.map(x => el('li', {}, el('b', {}, x.when), el('span', {}, x.what))))
    if (b.kind !== 'text') return null
    const chosen = ui.block === b.id
    const words = `提案書の「${b.name}」の段落を、もう少し短く`
    return el('div', { class: 'passage', 'data-block': b.id, 'data-chosen': chosen, 'data-changed': !!b.changedAt },
      el('p', { role: 'button', tabindex: '0', 'aria-label': `${b.name}の段落`, 'aria-pressed': chosen ? 'true' : 'false', onclick: () => { ui.block = chosen ? null : b.id; ui.sent = null; app.redraw() }, onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.target.click() } } }, b.changedAt ? el('mark', {}, b.text) : b.text),
      b.changedAt ? el('div', { class: 'passage-changed' }, el('span', {}, icon('spark'), `AI が短くしました ${time(b.changedAt)}`), el('button', { type: 'button', class: 'link', 'aria-expanded': ui.before === b.id ? 'true' : 'false', onclick: () => { ui.before = ui.before === b.id ? null : b.id; app.redraw() } }, ui.before === b.id ? '前の文を閉じる' : '前の文を見る')) : null,
      ui.before === b.id && b.before ? el('p', { class: 'passage-before' }, b.before) : null,
      chosen && !b.changedAt ? el('div', { class: 'passage-tools' }, ui.sent === b.id
        ? el('span', { class: 'passage-sent' }, '右の「AIへの相談」に入れました。文を確かめて、送ってください。')
        : [button('短くしてもらう', () => void app.consult(words, doc.id, b.id, () => { ui.sent = b.id }), { primary: true, icon: 'chat' }), el('span', {}, '右の「AIへの相談」に文が入ります。送るのはあなたです。')]) : null)
  }

  function paper(deal, doc, ui, run) {
    return el('div', { class: 'reading' },
      el('header', { class: 'reading-head' }, el('div', {}, el('h2', {}, '提案書ができました'), el('p', {}, `AI が ${date(doc.madeAt)} ${time(doc.madeAt)} に作りました。直したい段落を押してください。`)),
        el('div', { class: 'reading-do' }, run ? button(ui.log ? 'AI がしたことを閉じる' : 'AI がしたこと', () => { ui.log = !ui.log; app.redraw() }, { quiet: true }) : null, button('見積へ進む', () => app.show('quote'), { next: true }))),
      ui.log && run ? progress(run) : null,
      el('article', { class: 'paper' }, doc.blocks.map(b => block(deal, doc, ui, b))))
  }

  window.desk.screen({
    id: 'proposal', label: '提案書', fields: ['amount', 'scope', 'budget'],
    note(deal) {
      const run = deal.run(STEP)
      if (run && run.wait) return { text: 'AI が聞いています', tone: 'ask' }
      if (run && run.state === 'running') return { text: 'AI が作っています', tone: 'now' }
      return deal.documents.some(d => d.kind === 'proposal') ? { text: 'できました', tone: 'done' } : { text: 'まだありません' }
    },
    render(deal, ui) {
      const doc = deal.documents.find(d => d.kind === 'proposal')
      const run = deal.run(STEP)
      if (run && (run.state === 'running' || run.wait)) return making(run)
      if (doc) return paper(deal, doc, ui, run)
      const read = deal.linked.filter(x => x.kind === 'meeting' && x.state === 'read')
      const ready = read.length > 0 && deal.record.fields.stage === 'proposal'
      const failed = run && run.events.find(e => e.kind === 'run_failed')
      return el('section', { class: 'begin' },
        failed ? el('p', { class: 'acb-error', role: 'alert' }, failed.text) : null,
        el('h2', {}, 'この案件の提案書を、AI が作ります'),
        el('p', {}, '読んだ物と案件の記録から、お客さまに見せられる形まで作ります。途中で決めることがあれば、AI が聞きます。'),
        el('ul', { class: 'begin-uses' },
          el('li', { 'data-has': read.length > 0 }, icon(read.length ? 'check' : 'minus'), read.length ? `商談の議事録 ${read.length} 件（${read.map(x => x.title).join('、')}）` : '商談の議事録は、まだありません'),
          el('li', { 'data-has': true }, icon('check'), '前に出した、近い会社への提案書'),
          el('li', { 'data-has': true }, icon('check'), `案件の金額（${window.desk.man(deal.record.fields.amount)}）と対象の部署`)),
        button('提案書を作り始める', () => void app.start(STEP), { primary: true, icon: 'spark', disabled: !ready }),
        ready ? null : el('p', { class: 'why-not' }, read.length ? `この案件は「${window.desk.stageLabel(deal.record.fields.stage)}」まで進んでいるので、新しい提案書は作りません。` : '商談が終わって議事録が届くと、作り始められます。'))
    },
  })
})()
