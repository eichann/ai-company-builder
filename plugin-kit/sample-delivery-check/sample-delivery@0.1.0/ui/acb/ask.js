/* acb-kit part: ask 1.0.0 needs base>=1.0 parts.css>=1.1 sha256:111412f2ee8534178134721eec1b7f37bc405c2fa0f3e6ebece555fe2b3f6d28 */
// A window that asks before something is done. The browser's own confirm() does nothing in a plugin's screen.
//
//   if (await acbUi.ask({ title: '3件を失注にしますか？', yes: '失注にする', danger: true }, '見込みの表から消えます。')) { … }
//
//   const why = el('textarea', { 'aria-label': '理由' })
//   const yes = await acbUi.ask({ title: '戻しますか？', yes: '戻す', check: () => (why.value.trim() ? '' : '理由を書いてください') }, why)
//
// true only when the `yes` button was pressed. After the words come your own content: text, elements, fields.
// title · yes: what the button does, as a verb · no: 「やめる」 · danger: true for deleting (red, and it starts on `no`) ·
// check: () => a sentence saying what to put right first ('' = fine).
// Sending outside the company and approvals have the core's own windows; this one does not stand in for them.
window.acbUi.ask = (() => {
  const { el, draw, typing } = window.acbUi
  let count = 0
  let open = false

  return function ask(options, ...content) {
    const { title, yes, no = 'やめる', danger = false, check } = options
    if (!title || !yes) throw new Error('ask: title（何をするか）と yes（ボタンの言葉）を書いてください')
    if (open) throw new Error('ask: 確かめる窓は、もう1つ開いています')
    open = true
    const from = document.activeElement
    const id = `acb-ask-${++count}`
    const inner = el('div', { id: `${id}-body`, class: 'acb-ui-ask-body' })
    const said = el('p', { class: 'acb-error', role: 'alert' })
    // The second press of a double click, or a key still held down, was meant for the button that opened this.
    const press = run => e => { if (e.detail < 2) run() }
    const noButton = el('button', { type: 'button', class: 'acb-button', onclick: press(() => close(false)) }, no)
    const yesButton = el('button', { type: 'button', class: 'acb-button', 'data-primary': !danger, 'data-danger': danger, onclick: press(() => {
      const wrong = check ? check() : ''
      if (wrong) say(wrong)
      else close(true)
    }) }, yes)
    const box = el('dialog', { class: 'acb-ui-ask', role: danger ? 'alertdialog' : null, 'aria-labelledby': id, 'aria-describedby': `${id}-body` },
      el('h2', { id, class: 'acb-title' }, title), inner, said, el('div', { class: 'acb-row' }, noButton, yesButton))
    draw(inner, ...content)
    said.hidden = true

    let done
    let warned = false
    let typed = false
    let settled = false
    const answer = new Promise(resolve => { done = resolve })
    function say(words) {
      draw(said, words)
      said.hidden = false
    }
    /** Esc is easily pressed by mistake, so what was typed is not thrown away by one; the button is meant. */
    function escape() {
      if (!warned && (typed || typing(inner))) {
        warned = true
        say(`書いた物があります。もう一度 Esc を押すか［${no}］を押すと、消して閉じます。`)
      } else close(false)
    }
    function close(result) {
      if (settled) return
      settled = true
      gone.disconnect()
      box.close()
      box.remove()
      open = false
      // Back to where it was opened; when that is gone, the page's heading.
      const back = from && from !== document.body && from.isConnected ? from : document.querySelector('h1')
      if (back && back !== from && !back.hasAttribute('tabindex')) back.tabIndex = -1
      back?.focus({ preventScroll: true })
      done(result)
    }
    box.addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.repeat && e.target.closest('button')) e.preventDefault()
      if (e.key !== 'Escape' || e.isComposing) return
      e.preventDefault()
      if (!e.repeat) escape()
    })
    inner.addEventListener('input', () => { typed = true; warned = false; said.hidden = true })
    box.addEventListener('cancel', e => { if (e.target === box) e.preventDefault() })
    // Closed another way by the browser: that is a no.
    box.addEventListener('close', () => close(false))
    // Taken away with the whole page: that is a no too, and the next one can open.
    const gone = new MutationObserver(() => { if (!box.isConnected) close(false) })
    gone.observe(document.documentElement, { childList: true })
    // Outside <body>, so a screen that draws the whole page does not take it away.
    document.documentElement.append(box)
    box.showModal()
    const field = inner.querySelector('input, textarea, select')
    ;(field || (danger ? noButton : yesButton)).focus()
    return answer
  }
})()
