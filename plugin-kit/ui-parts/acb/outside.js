/* acb-kit part: outside 1.0.0 needs base>=1.0 */
// For records copied from an outside system: one quiet line that says as of when they are, and one more reading of the
// screen when ACB, which looks for changes behind the first answer, has them.
//
//   const copied = acbUi.outside({
//     ask: () => acb.call('records.query', { type: 'deal', limit: 1 }),      // a type that is copied
//     load: async () => { … read and draw …; draw(app, copied.el, …) },      // throws when it could not
//   })
//   await copied.load()                                                       // at first, and after every save too
//
//   // An answer of a 業務の関数 that the records moved under is asked for once more; the second answer is the answer.
//   const sum = await acbUi.outside.steady(() => acb.call('compute.run', { name: 'forecast', input }))
//
// The outside system's name comes with the answer; do not write it in the screen. Nothing is asked on a clock: only while
// ACB says it is reading, 3 seconds later and then ever less often. No line for records that are not copied, or on a
// server that does not say. `load` runs one at a time; what is half-typed stays, as after any `draw`.
window.acbUi.outside = (() => {
  const { el, draw, own } = window.acbUi
  const FIRST_WAIT_MS = 3_000
  const LONGEST_WAIT_MS = 30_000
  /** Asked in vain this often in a row (offline, turned off): not asked again until the screen loads. */
  const VAIN = 3
  const ZONE = 'Asia/Tokyo'

  const dayOf = ms => new Date(ms).toLocaleDateString('sv-SE', { timeZone: ZONE })
  /** 14:02 today, 12/26 14:02 this year, else with the year. */
  function timeOf(iso) {
    const ms = iso ? Date.parse(iso) : NaN
    if (Number.isNaN(ms)) return null
    const [day, today] = [dayOf(ms), dayOf(Date.now())]
    const [y, m, d] = day.split('-').map(Number)
    const time = new Date(ms).toLocaleTimeString('ja-JP', { hour: 'numeric', minute: '2-digit', timeZone: ZONE })
    return day === today ? time : `${today.startsWith(`${y}-`) ? '' : `${y}/`}${m}/${d} ${time}`
  }
  function wordsOf(o, late) {
    if (!o?.name) return ''
    const at = timeOf(o.readAt)
    const what = at === null ? `${o.name} から前に取り込んだ内容です` : `${o.name} の ${at} の内容です`
    if (late) return `${what}。新しい内容は、開き直すと出ます`
    if (o.state === 'reading') return `${what}。新しい内容を読んでいます`
    return o.state === 'not-read' ? `${what}。新しい内容は、いまは読めませんでした` : what
  }

  function outside({ ask, load }) {
    if (typeof ask !== 'function' || typeof load !== 'function') throw new Error('outside: ask（外から取り込む型を読む呼び出し）と load（読んで描く）を書いてください')
    const line = own(el('span', { class: 'acb-muted acb-ui-outside', role: 'status' }))
    /** Each load ends the following of the one before. */
    let round = 0
    let timer
    let running = Promise.resolve()
    /** Asked for and not begun: whoever asks meanwhile gets the same one. */
    let waiting = null
    /** What the line tells of: never newer than what is on screen. */
    let shown = null
    const say = (o, late = false) => { shown = o; draw(line, wordsOf(o, late)) }

    /** Where the copy stands: { o } (null: not copied, or not told), or null when no answer came. */
    async function stand() {
      try {
        const a = await ask()
        return a?.ok ? { o: a.data?.outside ?? null } : null
      } catch { return null }
    }

    /** After the running one, so that an older reading never draws over a newer one. */
    function queue(job) {
      const mine = running.then(job)
      running = mine.catch(() => {})
      return mine
    }

    async function read() {
      const mine = ++round
      clearTimeout(timer)
      // Asked before the reading: "read" then means that what is read next has it.
      const o = (await stand())?.o ?? null
      try {
        await load()
        say(o)
      } finally {
        // Also when it failed: what is being read may be why.
        if (o?.state === 'reading') follow(mine, FIRST_WAIT_MS, 0)
      }
    }

    function follow(mine, waitMs, vain) {
      if (mine !== round) return
      timer = setTimeout(async () => {
        const now = await stand()
        if (mine !== round) return
        if (now === null && vain + 1 >= VAIN) { say(shown && { ...shown, state: 'not-read' }); return }
        if (now === null || now.o?.state === 'reading') { follow(mine, Math.min(waitMs * 1.5, LONGEST_WAIT_MS), now === null ? vain + 1 : 0); return }
        await queue(async () => {
          // A load asked for meanwhile reads it all anyway.
          if (mine !== round) return
          try { await load(); say(now.o) } catch (error) { console.error(error); say(shown, true) }
        })
      }, waitMs)
    }

    return {
      el: line,
      /** Reads and draws, and once more by itself when what changed outside has come. Fails as `load` does. */
      load() {
        waiting ??= queue(() => { waiting = null; return read() })
        return waiting
      },
    }
  }

  /** The call's answer; once more when the records moved while it was computed. */
  outside.steady = async call => {
    const a = await call()
    return a?.ok === false && a.error?.code === 'COMPUTE_CHANGED' ? call() : a
  }
  return outside
})()
