// お礼のメール: AI が用意した下書きと、いっしょに送る物。送るのは ACB の窓で人が押す（この画面からは送れない）。
(() => {
  const { el, icon, button, time, app } = window.desk
  const STEP = 'send_thanks'
  const of = (doc, kind) => doc.blocks.filter(b => b.kind === kind)
  const sentAt = deal => { for (const r of deal.runs.values()) { const e = r.step === STEP && r.events.find(x => x.kind === 'confirmed'); if (e) return e.at } return null }

  window.desk.screen({
    id: 'mail', label: 'お礼のメール', fields: ['contact', 'next_step', 'next_due'],
    note(deal) {
      if (sentAt(deal)) return { text: '送りました', tone: 'done' }
      return deal.documents.some(d => d.kind === 'mail') ? { text: '下書きがあります', tone: 'now' } : { text: 'まだありません' }
    },
    render(deal) {
      const doc = deal.documents.find(d => d.kind === 'mail')
      if (!doc) return el('section', { class: 'blank' }, icon('mail'), el('h2', {}, '下書きは、まだありません'), el('p', {}, '商談が終わると、AI がお礼のメールの下書きを用意して、ここに出します。'))
      const run = deal.run(STEP)
      const sent = sentAt(deal)
      const waiting = !sent && run && run.wait && run.state !== 'ended'
      const proposal = deal.documents.find(d => d.kind === 'proposal')
      const quote = window.desk.quoteReady(deal)
      // A run that is just closing is not started again (it would answer the old one).
      const closing = run && !run.wait && run.state === 'running'
      const ready = !!proposal && quote.ok
      const stopped = !sent && run && run.state === 'ended' && run.events.some(e => e.kind === 'cancelled')
      const [aProposal, aQuote] = of(doc, 'attachment')
      const thing = (file, ok, text, view, go) => el('li', { 'data-ready': ok }, icon(ok ? 'clip' : 'clock'), el('div', {}, el('b', {}, file.text), el('span', {}, text)), button(go, () => app.show(view), { quiet: true }))
      return el('div', { class: 'letter-page' },
        el('article', { class: 'letter' },
          el('header', {}, el('div', {}, el('span', {}, '宛先'), el('b', {}, of(doc, 'to_name')[0].text)), el('div', {}, el('span', {}, '件名'), el('b', {}, of(doc, 'subject')[0].text))),
          of(doc, 'body').map(b => el('p', {}, b.text)),
          sent ? el('span', { class: 'stamp' }, `${window.desk.date(sent)} 送信ずみ`) : null),
        el('aside', { class: 'letter-side' },
          el('section', { class: 'goes-with' }, el('h2', {}, 'いっしょに送る物'), el('ul', {},
            thing(aProposal, !!proposal, proposal ? 'できています' : 'まだありません', 'proposal', '読む'),
            thing(aQuote, quote.ok, quote.text, 'quote', '見る'))),
          sent
            ? el('section', { class: 'send-box', 'data-tone': 'ok' }, el('h2', {}, icon('check'), `送りました ${time(sent)}`), el('p', {}, `提案書と見積書（${quote.text}）を添えて、${of(doc, 'to_name')[0].text}に送りました。`), el('p', {}, `次のアクションを「${deal.record.fields.next_step}（${window.desk.day(deal.record.fields.next_due)} まで）」にしました。`))
            : el('section', { class: 'send-box' },
              el('h2', {}, waiting ? 'ACB の窓で確かめています' : '送る前に確かめます'),
              el('p', {}, waiting ? '重なって出ている窓で、宛先と添付を見てから送ってください。閉じても、下書きは残ります。' : stopped ? '送らずに止めました。もう一度、確かめて送れます。' : 'ACB の窓が重なって出ます。宛先と添付を見て、送るのはそこで押します。'),
              button(waiting ? 'もう一度、窓を開く' : '確かめて送る', () => void (waiting ? app.confirm(run) : app.start(STEP)), { primary: true, icon: 'send', disabled: !ready || closing }),
              ready ? null : el('p', { class: 'why-not' }, !proposal ? '提案書ができると送れます。' : quote.why))))
    },
  })
})()
