// 番組づくり（見本）: what the four stage screens share. One file per stage in stages/, each registering itself with
// show.stage({ … }); index.js is the shell around them (the episodes, the stage tabs, the AI's run, the routing).
//
// A stage: { state, no, label, step,             the record's state it works in, its name, the plugin's step the AI runs
//            fields,                             the record fields this screen shows (told to ACB's consultation)
//            shapes,                             the shapes of AI data (`show`) this screen draws
//            next: { what, ai, you },            what is said before the stage has begun
//            start, again,                       the button that starts the AI, and the one that starts it once more
//            render(ctx) }                       its content: an array of elements
// ctx: { record, mode: 'done' | 'now', run, events, open (the open question / confirmation; only of the stage the record is at),
//        unsure (it may have gone out: nothing may be sent again), consulted (what ACB's
//        consultation handed this screen), ui (this stage's own view state), words (an answer being written, by its question), answer(a), confirm(), act(action, fields => args), redraw() }
window.show = (() => {
  const { el } = window.acbParts
  const stages = []
  /** What a person does for the recording day (flags of the record): theirs to tick until it is done, whatever stage the AI is at. */
  const TICKS = ['studio_booked', 'tech_asked', 'guide_ready']
  return {
    el,
    stages,
    TICKS,
    ticksLeft: fields => TICKS.filter(k => fields[k] !== true).length,
    stage(def) { stages.push(def) },
    /** The newest data of a shape the run handed the screen (null: none yet). */
    shown(events, shape) {
      const e = events.filter(x => x.kind === 'show' && x.shape === shape).pop()
      return e && e.data != null ? e.data : null
    },
    /** The id the person chose at the run's last answered question that had `id` among its choices. */
    chosen(events, ids) {
      const a = events.filter(x => x.kind === 'answered' && ids.includes(x.choice)).pop()
      return a ? a.choice : null
    },
    /** The open question's button for one choice (null: it is not asked now). */
    choice(ctx, id) {
      const c = ctx.open && ctx.open.kind === 'ask' && ctx.open.choices.find(x => x.id === id)
      return c ? el('button', { class: 'acb-button', 'data-primary': true, title: c.hint || false, onclick: () => ctx.answer({ choice: id }) }, c.label) : null
    },
    /** 2026-12-26 → { month, day, week, text } (null: no date). */
    day(date, offset) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null
      const d = new Date(`${date}T00:00:00Z`)
      d.setUTCDate(d.getUTCDate() + (offset || 0))
      const [month, day, week] = [d.getUTCMonth() + 1, d.getUTCDate(), '日月火水木金土'[d.getUTCDay()]]
      return { month, day, week, text: `${month}/${day}（${week}）` }
    },
  }
})()
