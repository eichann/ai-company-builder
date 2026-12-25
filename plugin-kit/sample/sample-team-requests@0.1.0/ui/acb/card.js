/* acb-kit part: card 1.0.0 needs base>=1.0 parts.css>=1.5 sha256:7f751ed9f93c4c4df4498b55b060db8d5fe8915e8aa9b4e38d8c2426ca8c0e42 */
// One matter, with the strong things strong: what is so now → anything unusual → the value that matters → the rest →
// one press. The same names and order as the app's own InfoCard (and `@acb/blocks`' for a screen in React).
//
//   acbUi.card({
//     state: 'ask', title: '申請する準備ができました', where: '備品の申請サイト',
//     alerts: [dup ? '同じ件名の申請が、もうあるようです' : null],
//     keyValues: [{ label: '金額（税込）', value: acbUi.yen(23100) }],
//     values: [{ label: '希望日', value: acbUi.day('2027-01-22') }],
//     primary: { label: '申請する', onclick: () => send() }, others: [{ label: 'やめる', onclick: stop }],
//     note: '1件送ります。取り消せません', more: [el('p', {}, '…')],
//   }, el('p', {}, 'your own content, between the values and the buttons'))
//
// state: ask (a person's turn) / running / done / awaiting (someone else's turn) / attention / failed / plain; only its mark is coloured.
// alerts: what is not as usual (one band holds them all) · keyValues: at most two, large · values: label and value;
// from: where the value comes from, look: true to have it looked at, long: true for a long text (label above) ·
// primary: the one thing to do next, blue, sending too; there is no second · others: { danger: true } is red, for deleting only ·
// note: one line · more: behind 「くわしく」, closed at first. Never put there: anything unusual, who it goes to, an amount.
// A value that is null or '' is left out (say it in `alerts` when it is missing and matters). `key` and `record` (a record's id) as in a list.
//
//   acbUi.rows([{ key: r.id, record: r.id, title: r.title, next: '次にすること', value: acbUi.yen(…), action: { label: '進める', onclick }, open: () => show(r) }], { label: 'ほかの物' })
//
// The matters that are not first: one line each, what to do next under the name, one value at the right, one plain button;
// `open` makes the name itself a button.
//
//   acbUi.yen(23100) → 「23,100円」 · acbUi.day('2027-01-22') → 「2027年1月22日（金）」. What they cannot read stays as it came.
Object.assign(window.acbUi, (() => {
  const { el } = window.acbUi
  const list = v => (Array.isArray(v) ? v : [v]).flat(Infinity).filter(x => x != null && x !== false && x !== '')
  const has = v => list(v && v.value).length > 0

  /** Not pressed twice while it runs; the second press of a double click was not meant for what is drawn next. */
  const button = (b, kind) => el('button', { type: 'button', class: 'acb-button', 'data-primary': kind === 'primary', 'data-danger': b.danger === true, 'aria-label': b.name, onclick: async e => {
    const at = e.currentTarget
    if (e.detail > 1 || at.disabled) return
    at.disabled = true
    try { await b.onclick(e) } finally { at.disabled = false }
  } }, b.label)
  const from = v => (v.from ? el('span', { class: 'acb-ui-card-from' }, v.from) : null)

  function card(options, ...children) {
    const { key, record, state = 'plain', title, where, note, more } = options
    const big = list(options.keyValues).filter(has)
    // Two large values are strong; three are none. The others are still shown, with the rest.
    const values = [...big.slice(2), ...list(options.values).filter(has)]
    const alerts = list(options.alerts)
    const buttons = [options.primary ? button(options.primary, 'primary') : null, ...list(options.others).map(b => button(b))].filter(Boolean)
    const rest = list(more)
    return el('section', { key, class: 'acb-ui-card', 'data-record': record },
      el('div', { class: 'acb-ui-card-head' },
        state === 'plain' ? null : el('span', { class: 'acb-ui-card-mark', 'data-state': state, 'aria-hidden': 'true' }),
        el('h2', {}, title), where ? el('span', { class: 'acb-ui-card-where' }, where) : null),
      alerts.length ? el('div', { class: 'acb-ui-card-alert', role: 'note' }, alerts.map(a => el('p', {}, a))) : null,
      big.length ? el('dl', { class: 'acb-ui-card-big' }, big.slice(0, 2).map(v => el('div', {}, el('dt', {}, v.label), el('dd', {}, v.value), v.from ? el('dd', { class: 'acb-ui-card-from' }, v.from) : null))) : null,
      values.length ? el('dl', { class: 'acb-ui-card-values' }, values.map(v => el('div', { 'data-long': v.long === true }, el('dt', {}, v.label), el('dd', {}, el('span', { 'data-look': v.look === true }, v.value), from(v))))) : null,
      list(children).length ? el('div', { class: 'acb-ui-card-own' }, children) : null,
      buttons.length || note ? el('div', { class: 'acb-ui-card-press' }, buttons, note ? el('span', { class: 'acb-ui-card-from' }, note) : null) : null,
      rest.length ? el('details', { class: 'acb-ui-card-more' }, el('summary', {}, 'くわしく'), el('div', {}, rest)) : null)
  }

  const rows = (items, { label } = {}) => el('ul', { class: 'acb-ui-rows', 'aria-label': label }, list(items).map(r => el('li', { key: r.key, 'data-record': r.record },
    el('div', { class: 'acb-ui-rows-what' }, r.open ? el('button', { type: 'button', class: 'acb-ui-rows-open', onclick: r.open }, r.title) : el('strong', {}, r.title), r.next ? el('span', {}, r.next) : null),
    has(r) ? el('span', { class: 'acb-ui-rows-value' }, r.value) : null,
    r.action ? button({ name: `${r.title}: ${r.action.label}`, ...r.action }) : null)))

  /** Whole yen only; an amount written another way is shown as it is, never guessed. */
  const yen = v => (Number.isSafeInteger(v) ? `${v.toLocaleString('ja-JP')}円` : v == null ? '' : String(v))
  /** A real YYYY-MM-DD only (no time zone can move it); anything else is shown as it is. */
  function day(v) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v ?? '')
    if (!m) return v == null ? '' : String(v)
    const at = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
    if (at.toISOString().slice(0, 10) !== v) return v
    return `${+m[1]}年${+m[2]}月${+m[3]}日（${'日月火水木金土'[at.getUTCDay()]}）`
  }
  return { card, rows, yen, day }
})())
