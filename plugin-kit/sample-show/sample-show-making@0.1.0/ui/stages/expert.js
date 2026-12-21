// ② 専門家: 左に候補の人と、いまどこまで進んだか。右に、その人とのメールのやりとり。送るのは本体の確かめの窓だけ。
(() => {
  const { el, shown, chosen, choice, day } = window.show
  const STATUS = {
    candidate: { label: '候補', tone: '' }, draft: { label: '下書き', tone: 'wait' }, confirm: { label: '送る前', tone: 'wait' }, unsure: { label: '確かめ中', tone: 'wait' },
    sent: { label: '返信待ち', tone: 'info' }, replied: { label: '返信あり', tone: 'info' }, booked: { label: '出演決定', tone: 'done' }, stopped: { label: '送っていません', tone: '' },
  }
  const face = name => el('span', { class: 'face', 'aria-hidden': 'true' }, name.replace(/^見本\s*/, '').slice(0, 1))
  const chip = s => el('span', { class: 'status', 'data-tone': STATUS[s].tone }, STATUS[s].label)

  /** The mail thread of the person asked, read from the run's events after they were chosen. */
  function threadOf(ctx) {
    const { events, record } = ctx
    const at = events.map(e => e.kind).lastIndexOf('answered')
    const after = at < 0 ? [] : events.slice(at + 1)
    const has = kind => after.some(e => e.kind === kind)
    const draft = after.find(e => e.kind === 'deliverable' && e.form === 'mail_draft') || null
    const reply = has('confirmed') ? after.find(e => e.kind === 'milestone') || null : null
    const confirming = ctx.open && ctx.open.kind === 'confirm' ? ctx.open : null
    const status = record.fields.guest ? 'booked' : reply ? 'replied' : has('confirmed') ? 'sent' : has('cancelled') ? 'stopped' : confirming ? (ctx.unsure ? 'unsure' : 'confirm') : 'draft'
    return { draft, reply, confirming, status }
  }

  function people(ctx) {
    const list = (shown(ctx.events, 'guest_cards') || []).map(p => ({ ...p }))
    for (const e of ctx.consulted) if (e.shape === 'guest_cards' && Array.isArray(e.data)) for (const p of e.data) if (!list.some(x => x.name === p.name)) list.push({ ...p, from: e.title || 'AIへの相談から' })
    const { guest, guest_title: title } = ctx.record.fields
    if (guest && !list.some(p => p.name === guest)) list.unshift({ name: guest, title: title || '' })
    return list
  }

  function thread(ctx, person, asked, t) {
    const f = ctx.record.fields
    const profile = person.why || person.risk ? el('dl', { class: 'profile' },
      person.why ? el('div', {}, el('dt', {}, 'なぜこの人'), el('dd', {}, person.why)) : null,
      person.risk ? el('div', {}, el('dt', {}, '気をつけること'), el('dd', {}, person.risk)) : null) : null
    const mine = asked === person.id && asked
    const booked = f.guest === person.name
    return el('section', { class: 'thread', 'aria-label': `${person.name}さんとのやりとり` },
      el('header', { class: 'thread-head' }, face(person.name), el('div', {}, el('h3', {}, `${person.name} さん`), el('p', { class: 'acb-muted' }, person.title)), mine ? chip(t.status) : booked ? chip('booked') : null),
      el('div', { class: 'thread-body' }, profile,
        !mine && !booked ? el('p', { class: 'thread-none' }, asked || f.guest ? 'この人には頼んでいません。' : person.from ? 'AIへの相談で出た候補です。まだ頼んでいません。' : 'まだ頼んでいません。頼むと決めると、AI が依頼メールを書きます。') : null,
        mine && !t.draft && t.status === 'draft' ? el('p', { class: 'writing' }, 'AI が依頼メールを書いています') : null,
        mine && t.draft ? el('article', { class: 'mail', 'data-side': 'ours', 'data-draft': !['sent', 'replied', 'booked'].includes(t.status) },
          el('h4', {}, t.draft.title), t.draft.preview && t.draft.preview.lines ? t.draft.preview.lines.map(l => el('p', {}, l)) : null,
          el('footer', {}, ['sent', 'replied', 'booked'].includes(t.status) ? '送りました' : 'まだ送っていません')) : null,
        mine && t.confirming ? el('div', { class: 'to-send' }, el('p', {}, t.status === 'unsure' ? '送れたかどうか確かめています。分かるまで先へ進みません。' : '宛先と中身は、本体の確かめの窓で見てから送ります。'), t.status === 'unsure' ? null : el('button', { class: 'acb-button', 'data-primary': true, onclick: () => ctx.confirm() }, '確かめて送る')) : null,
        mine && t.status === 'stopped' ? el('p', { class: 'thread-none' }, '送らずに止めました。') : null,
        mine && t.status === 'sent' ? el('p', { class: 'writing' }, '返信を待っています') : null,
        mine && t.reply ? el('article', { class: 'mail', 'data-side': 'theirs' }, el('h4', {}, `${person.name} さんから`), el('p', {}, t.reply.text)) : null,
        booked ? el('p', { class: 'booked' }, `出演が決まりました${f.record_date ? `。収録は ${day(f.record_date).text}です` : ''}`) : null))
  }

  window.show.stage({
    state: 'expert', no: '②', label: '専門家', step: 'expert_ask', fields: ['guest', 'guest_title', 'guest_email', 'record_date'], shapes: ['guest_cards'],
    start: 'AI に専門家を探してもらう', again: 'もう一度、AI に専門家を探してもらう',
    next: { what: '話を聞く人を選んで、出演をお願いします。候補の人とのメールのやりとりが、ここに人ごとに並びます。', ai: ['詳しい人を探す', '依頼メールを書く', '返信を待つ'], you: ['頼む人を選ぶ', 'メールを確かめて送る'] },
    render(ctx) {
      const list = people(ctx)
      if (!list.length) return []
      const t = threadOf(ctx)
      const asked = chosen(ctx.events, list.map(p => p.id).filter(Boolean))
      const picked = list.find(p => p.name === ctx.ui.person) || list.find(p => p.id && p.id === asked) || list.find(p => p.name === ctx.record.fields.guest) || list[0]
      return [el('div', { class: 'outreach' },
        el('div', { class: 'people' },
          ctx.open && ctx.open.kind === 'ask' ? el('h3', { class: 'asked', 'aria-live': 'polite' }, ctx.open.question) : null,
          el('ul', {}, list.map(p => el('li', { class: 'person', 'data-on': p === picked },
            el('button', { class: 'person-open', 'aria-pressed': p === picked ? 'true' : 'false', onclick: () => { ctx.ui.person = p.name; ctx.redraw() } }, face(p.name),
              el('span', { class: 'person-name' }, el('b', {}, p.name), el('span', { class: 'acb-muted' }, p.title), p.from ? el('span', { class: 'show-from' }, p.from) : null),
              chip(p.id && p.id === asked ? t.status : p.name === ctx.record.fields.guest ? 'booked' : 'candidate')),
            p.id ? choice(ctx, p.id) : null)))),
        thread(ctx, picked, asked, t))]
    },
  })
})()
