// 見積: 部署・人数・割引を変えると、その場で計算する（業務の関数）。割引が決まりを超えたら承認をお願いし、答えは開いたままの画面に出る。
(() => {
  const { el, icon, button, yen, time, app } = window.desk
  const OP = 'update_deal'
  const INPUTS = [
    { key: 'departments', label: '部署の数', unit: '部署', min: 1, max: 20, step: 1, field: 'quote_departments' },
    { key: 'people', label: '人数', unit: '人', min: 1, max: 2000, step: 10, field: 'quote_people' },
    { key: 'discount', label: '割引（%）', unit: '%', min: 0, max: 50, step: 1, field: 'quote_discount' },
  ]
  const typed = (ui, i, deal) => ui[i.key] ?? String(deal.record.fields[i.field] ?? i.min)
  const valueOf = (ui, i, deal) => { const t = typed(ui, i, deal).trim(); const n = Number(t); return t !== '' && Number.isInteger(n) && n >= i.min && n <= i.max ? n : null }

  /** The numbers for what is typed now; the last ones stay while the next are computed. */
  function compute(ui, input) {
    const key = JSON.stringify(input)
    if (ui.computing === key) return
    ui.computing = key
    Promise.all([app.compute('quote_price', input), app.compute('discount_rule', { discount: input.discount })])
      .then(([price, rule]) => { if (ui.computing !== key) return; ui.answer = { key, price, rule }; ui.failed = null; app.update() })
      .catch(e => { if (ui.computing === key) { ui.failed = e.message; app.update() } })
  }

  const fieldsOf = (input, total) => ({ quote_departments: input.departments, quote_people: input.people, quote_discount: input.discount, quote_state: 'decided', amount: total })
  const same = (a, b) => Object.entries(a).every(([k, v]) => b[k] === v)

  /** Where the quote stands: what the person may do next, or who is being waited for. */
  function standing(deal, ui, input, a) {
    const want = fieldsOf(input, a.price.total)
    const asked = deal.approvals.find(x => x.operation === OP && same(want, x.input.fields || {}))
    const pending = deal.approvals.find(x => x.state === 'pending')
    const who = (deal.approvers[OP] || [])[0] || '責任者'
    if (asked && asked.state === 'approved' && same(want, deal.record.fields)) return { tone: 'ok', icon: 'check', title: `承認されました（${time(asked.at)}）`, text: `${asked.byName}さんが、割引 ${input.discount}% の見積を承認しました。この金額で送れます。`, next: button('お礼のメールへ進む', () => app.show('mail'), { next: true }) }
    if (pending) return pending === asked
      ? { tone: 'wait', icon: 'clock', title: `${who}さんの確認待ち`, text: `${time(pending.askedAt)} にお願いしました。この画面は開いたままでかまいません。承認されると、ここが変わります。` }
      : { tone: 'wait', icon: 'clock', title: `${who}さんは、別の内容の見積を確かめています`, text: `お願いしたのは割引 ${pending.input.fields.quote_discount}% の見積です。答えが来てから、もう一度お願いできます。` }
    if (a.rule.needs_approval) return { tone: 'ask', icon: 'flag', title: `${a.rule.limit}%を超えるので、${who}さんの承認が要ります`, text: asked && asked.state === 'sent_back' ? `${asked.byName}さんから差し戻されました（${time(asked.at)}）：${asked.note || '割引を見直してください'}` : 'お願いすると、金額と割引がそのまま届きます。承認されるまで、この見積は送れません。', next: button(asked ? 'もう一度お願いする' : '承認をお願いする', () => void app.askApproval(OP, want), { primary: true, icon: 'send' }) }
    if (same(want, deal.record.fields)) return { tone: 'ok', icon: 'check', title: 'この見積に決めてあります', text: `割引が ${a.rule.limit}% までなので、承認はいりません。`, next: button('お礼のメールへ進む', () => app.show('mail'), { next: true }) }
    return { tone: 'free', icon: 'pen', title: '承認なしで決められます', text: `割引が ${a.rule.limit}% までなので、あなたが決められます。案件の金額も、この見積に合わせて変わります。`, next: button('この見積に決める', () => void app.act('save_quote', want), { primary: true }) }
  }

  /** Whether the deal's saved quote may go out (the mail screen asks). */
  window.desk.quoteReady = deal => {
    const f = deal.record.fields
    const pending = deal.approvals.some(x => x.state === 'pending')
    const decided = f.quote_state === 'decided'
    return pending ? { ok: false, text: '割引の承認を待っています', why: '割引が承認されると送れます。' } : decided ? { ok: true, text: `${yen(f.amount)}（割引 ${f.quote_discount}%・税別）` } : { ok: false, text: 'まだ決まっていません', why: '見積が決まると送れます。' }
  }

  function control(deal, ui, i) {
    const set = v => { ui[i.key] = String(Math.min(i.max, Math.max(i.min, v))); app.redraw() }
    const now = valueOf(ui, i, deal)
    const input = el('input', { type: 'text', inputmode: 'numeric', id: `q-${i.key}`, 'data-key': `q-${i.key}`, 'aria-label': i.label, 'aria-invalid': now === null ? 'true' : false, size: 4, oninput: e => { ui[i.key] = e.target.value; app.redraw() } })
    input.value = typed(ui, i, deal)
    return el('div', { class: 'control' }, el('label', { for: `q-${i.key}` }, i.label.replace(/（.*）$/, '')),
      el('div', { class: 'stepper' },
        el('button', { type: 'button', 'aria-label': `${i.label}を減らす`, disabled: now !== null && now <= i.min, onclick: () => set((now ?? i.min) - i.step) }, icon('minus')), input, el('span', {}, i.unit),
        el('button', { type: 'button', 'aria-label': `${i.label}を増やす`, disabled: now !== null && now >= i.max, onclick: () => set((now ?? i.min) + i.step) }, icon('plus'))),
      now === null ? el('p', { class: 'edit-wrong' }, `${i.min}〜${i.max.toLocaleString('ja-JP')} の数字で書いてください`) : null)
  }

  /** The other deals' quotes, the nearest in price first: what a discount is usually like. */
  function others(deal) {
    const f = deal.record.fields
    const near = window.desk.app.deals().filter(d => d.id !== deal.record.id && d.fields.quote_state === 'decided').sort((a, b) => Math.abs(a.fields.amount - f.amount) - Math.abs(b.fields.amount - f.amount)).slice(0, 3)
    if (!near.length) return null
    return el('section', { class: 'others' }, el('h2', {}, 'ほかの案件の見積'), el('ul', {}, near.map(d => el('li', {}, el('b', {}, d.fields.customer), el('span', {}, `${d.fields.quote_departments}部署・${d.fields.quote_people}人`), el('span', {}, d.fields.quote_discount ? `割引 ${d.fields.quote_discount}%` : '割引なし'), el('span', { class: 'others-amount' }, yen(d.fields.amount))))))
  }

  window.desk.screen({
    id: 'quote', label: '見積', fields: ['quote_departments', 'quote_people', 'quote_discount', 'quote_state', 'amount'],
    note(deal) {
      const last = deal.approvals[0]
      if (last && last.state === 'pending') return { text: '承認待ち', tone: 'ask' }
      if (last && last.state === 'sent_back') return { text: '差し戻されました', tone: 'ask' }
      return window.desk.quoteReady(deal).ok ? { text: last && last.state === 'approved' ? '承認されました' : '決まりました', tone: 'done' } : { text: 'まだ決まっていません' }
    },
    render(deal, ui) {
      const values = INPUTS.map(i => [i.key, valueOf(ui, i, deal)])
      const input = values.every(([, v]) => v !== null) ? Object.fromEntries(values) : null
      if (input) compute(ui, input)
      const a = ui.answer
      const fresh = a && input && a.key === JSON.stringify(input)
      const line = (label, how, n, tone) => el('div', { class: 'line', 'data-tone': tone || false }, el('span', {}, label, how ? el('small', {}, how) : null), el('b', {}, yen(n)))
      const s = fresh ? standing(deal, ui, input, a) : null
      return el('div', { class: 'quote' },
        el('section', { class: 'quote-inputs' }, el('h2', {}, '条件'), INPUTS.map(i => control(deal, ui, i)),
          el('p', { class: 'quote-rule' }, '割引は 15% まで、担当が決められます。')),
        el('section', { class: 'quote-sheet', 'aria-live': 'polite' },
          el('header', {}, el('h2', {}, 'お見積り'), el('p', {}, `${deal.record.fields.customer} 御中・1年分`)),
          ui.failed ? el('p', { class: 'acb-error', role: 'alert' }, ui.failed) : null,
          a ? [
            line('基本料', `1部署 300,000 円`, a.price.base), line('利用料', '1人 15,000 円', a.price.usage),
            a.price.off ? line('割引', input ? `${JSON.parse(a.key).discount}%` : null, -a.price.off, 'off') : null,
            el('div', { class: 'total' }, el('span', {}, '合計（税別）'), el('b', {}, yen(a.price.total))),
            el('p', { class: 'with-tax' }, `税込み ${yen(a.price.with_tax)}`)] : el('p', { class: 'acb-muted' }, '計算しています…')),
        s ? el('section', { class: 'standing', 'data-tone': s.tone, 'aria-live': 'polite' }, el('span', { class: 'standing-icon' }, icon(s.icon)), el('div', {}, el('h2', {}, s.title), el('p', {}, s.text)), s.next || null) : null, others(deal))
    },
  })
})()
