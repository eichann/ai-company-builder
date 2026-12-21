// ③ 準備: 収録の日までの予定表。日ごとに、AI がしたことと、人がすること（印をつける）を並べる。
(() => {
  const { el, shown, choice, day, TICKS } = window.show

  function item(ctx, x) {
    if (x.who === 'note') return el('li', { class: 'plan-item' }, el('span', { class: 'plan-mark', 'aria-hidden': 'true' }, '◆'), el('div', {}, el('b', {}, x.text)))
    if (x.who === 'ai') return el('li', { class: 'plan-item', 'data-who': 'ai' }, el('span', { class: 'plan-mark', 'aria-hidden': 'true' }, '✓'), el('div', {}, el('b', {}, x.text), x.note ? el('p', { class: 'acb-muted' }, x.note) : null), el('span', { class: 'acb-chip', 'data-tone': 'ai' }, 'AI がしました'))
    const on = ctx.record.fields[x.field] === true
    // Every flag goes with the call (an action's arguments are all of them): the others as the record has them at the press.
    const tick = () => ctx.act('check_prep', now => Object.fromEntries(TICKS.map(k => [k, k === x.field ? !on : now[k] === true])))
    return el('li', { class: 'plan-item', 'data-who': 'person', 'data-done': on },
      el('button', { class: 'plan-check', role: 'checkbox', 'aria-checked': on ? 'true' : 'false', 'aria-label': x.text, onclick: tick }, on ? '✓' : ''),
      el('div', {}, el('b', {}, x.text), x.note ? el('p', { class: 'acb-muted' }, x.note) : null),
      el('span', { class: 'status', 'data-tone': on ? 'done' : 'wait' }, on ? '済み' : '人がすること'))
  }

  window.show.stage({
    state: 'prep', no: '③', label: '準備', step: 'prep', fields: ['guest', 'record_date', 'studio', ...TICKS], shapes: ['prep_plan'],
    start: 'AI に準備をまとめてもらう', again: 'もう一度、AI に準備をまとめてもらう',
    next: { what: '収録の日までにすることを、日ごとの予定表にします。', ai: ['スタジオの空きを確かめる', '技術の担当への依頼文を書く', '日ごとの予定にまとめる'], you: ['部屋の予約など、人がすることに印をつける'] },
    render(ctx) {
      const { record, events } = ctx
      const f = record.fields
      const plan = shown(events, 'prep_plan') || []
      const people = plan.flatMap(d => d.items).filter(x => x.who === 'person')
      const left = people.filter(x => f[x.field] !== true).length
      const date = day(f.record_date)
      const note = events.filter(e => e.kind === 'deliverable' && e.form === 'document').pop()
      return [
        el('header', { class: 'shoot' }, date ? el('div', { class: 'shoot-day' }, el('span', {}, `${date.month}月`), el('b', {}, String(date.day)), el('span', {}, `（${date.week}）`)) : null,
          el('div', {}, el('h3', {}, f.topic || record.title), el('p', { class: 'acb-muted' }, [f.guest ? `出演：${f.guest}さん` : '', f.studio ? `場所：${f.studio}` : ''].filter(Boolean).join('　'))),
          people.length ? el('p', { class: 'left', 'data-left': left > 0 }, left > 0 ? `人がすることが、あと ${left} つあります` : '人がすることは、全部済みました') : null),
        plan.length ? el('ol', { class: 'plan' }, plan.map(d => {
          const at = day(f.record_date, -d.before)
          return el('li', { class: 'plan-day', 'data-shoot': d.before === 0 }, el('div', { class: 'plan-date' }, el('b', {}, at ? at.text : ''), el('span', { class: 'acb-muted' }, d.before === 0 ? '収録の日' : `${d.before}日前`)),
            el('ul', {}, d.items.map(x => item(ctx, x))))
        })) : null,
        note ? el('details', { class: 'paper-note', open: ctx.ui.note || false, ontoggle: e => { ctx.ui.note = e.target.open } }, el('summary', {}, note.title), note.preview && note.preview.lines ? note.preview.lines.map(l => el('p', {}, l)) : null) : null,
        ctx.open && ctx.open.kind === 'ask' ? el('div', { class: 'go-on' }, el('h3', { class: 'asked', 'aria-live': 'polite' }, ctx.open.question), ctx.open.choices.map(c => choice(ctx, c.id))) : null,
      ]
    },
  })
})()
