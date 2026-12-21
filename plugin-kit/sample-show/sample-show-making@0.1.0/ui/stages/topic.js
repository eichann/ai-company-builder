// ① ネタ: 案を横に並べて、同じ項目どうしを見比べて、1つ選ぶ。
(() => {
  const { el, shown, chosen, choice } = window.show
  const ROWS = [['why', 'なぜ今'], ['guests', '話を聞けそうな人'], ['outline', '話の流れ'], ['risk', '気をつけること']]

  const cell = v => (Array.isArray(v) ? el('ul', {}, v.map(x => el('li', {}, x))) : el('p', {}, v || '—'))

  function card(ctx, idea, i, picked) {
    return el('article', { class: 'idea', 'data-picked': picked ? (picked === idea.id ? 'yes' : 'no') : false },
      el('header', {}, el('span', { class: 'idea-no' }, `案${i + 1}`), picked === idea.id ? el('span', { class: 'acb-chip', 'data-tone': 'done' }, 'これに決めました') : null, el('h3', {}, idea.title), el('p', { class: 'idea-angle' }, idea.angle)),
      ROWS.map(([key, label]) => el('div', { class: 'idea-row', 'data-row': key }, el('h4', {}, label), cell(idea[key]))),
      el('footer', {}, choice(ctx, idea.id)))
  }

  /** Words of one's own instead of one of the ideas (only while it is asked). */
  function ownWords(ctx) {
    if (!ctx.open || ctx.open.kind !== 'ask' || !ctx.open.freeText) return null
    const key = `${ctx.record.id} ${ctx.open.waitId}`
    const text = el('input', { type: 'text', class: 'show-free', value: ctx.words.get(key) || '', oninput: e => ctx.words.set(key, e.target.value), placeholder: 'どれでもなければ、ほかの考えを書く', 'aria-label': 'ほかの考えを書いて答える' })
    return el('form', { class: 'show-free-row', onsubmit: e => { e.preventDefault(); if (text.value.trim()) ctx.answer({ text: text.value.trim() }) } }, text, el('button', { class: 'acb-button', type: 'submit' }, '書いて答える'))
  }

  window.show.stage({
    state: 'topic', no: '①', label: 'ネタ', step: 'topic_pick', fields: ['topic', 'angle'], shapes: ['topic_cards'],
    start: 'AI にネタを探してもらう', again: 'もう一度、AI にネタを探してもらう',
    next: { what: '今週のニュースから案を3つ並べて、見比べて1つ選びます。', ai: ['ニュースを読む', '過去の放送と重ならないか確かめる', '案を3つに絞る'], you: ['案を1つ選ぶ'] },
    render(ctx) {
      const { record, events, mode } = ctx
      const ideas = shown(events, 'topic_cards') || []
      const picked = chosen(events, ideas.map(x => x.id))
      const { topic, angle } = record.fields
      return [
        topic || angle ? el('dl', { class: 'decided', 'data-changed': ctx.changed.has('topic') || ctx.changed.has('angle') ? 'ai' : false },
          topic ? el('div', {}, el('dt', {}, '決めたネタ'), el('dd', {}, topic)) : null,
          angle ? el('div', {}, el('dt', {}, topic ? '切り口' : 'いまの切り口'), el('dd', {}, angle)) : null,
          ctx.changed.has('angle') ? el('span', { class: 'acb-chip', 'data-tone': 'ai' }, 'AI が直しました') : null) : null,
        ctx.open && ctx.open.kind === 'ask' ? el('h3', { class: 'asked', 'aria-live': 'polite' }, ctx.open.question) : null,
        ideas.length ? el('div', { class: 'ideas', style: `--ideas:${ideas.length}` }, ideas.map((x, i) => card(ctx, x, i, picked))) : null,
        ideas.length === 0 && mode === 'done' ? el('p', { class: 'acb-muted' }, 'この収録は、案の並びが残る前に決まりました。') : null,
        ownWords(ctx),
      ]
    },
  })
})()
