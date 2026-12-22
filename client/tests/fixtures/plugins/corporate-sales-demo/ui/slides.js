// The proposal draft as slides (16:9), shown over the screen inside the frame. Reads nothing
// itself: app.js hands it the deck that `files.read` answered.
window.acbSlides = (() => {
  const root = () => document.getElementById('slides')
  let deck = null
  let at = 0

  function el(tag, cls, text) {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    if (text !== undefined) n.textContent = text
    return n
  }

  function draw() {
    const r = root()
    r.replaceChildren()
    const s = deck.slides[at]
    const bar = el('div', 'slides-bar')
    bar.append(el('span', 'slides-title', deck.title), el('span', 'muted', `${at + 1} / ${deck.slides.length}`))
    const close = el('button', 'btn', '閉じる')
    close.addEventListener('click', hide)
    bar.append(close)

    const page = el('section', at === 0 ? 'slide slide-cover' : 'slide')
    page.setAttribute('aria-label', `スライド ${at + 1}`)
    page.append(el('p', 'slide-kicker', at === 0 ? '提案書（たたき台）' : s.heading))
    page.append(el('h2', 'slide-message', at === 0 ? s.heading : s.message))
    if (at === 0) page.append(el('p', 'slide-sub', s.message))
    const ul = el('ul', 'slide-bullets')
    for (const b of s.bullets) {
      const li = el('li', b.includes('【要確認】') ? 'needs-check' : '', b)
      ul.append(li)
    }
    page.append(ul)
    page.append(el('p', 'slide-foot', 'たたき台・社外秘'))

    const nav = el('div', 'slides-nav')
    const prev = el('button', 'btn', '← 前へ')
    prev.disabled = at === 0
    prev.addEventListener('click', () => { at -= 1; draw() })
    const next = el('button', 'btn btn-primary', '次へ →')
    next.disabled = at === deck.slides.length - 1
    next.addEventListener('click', () => { at += 1; draw() })
    const note = el('span', 'muted', s.note ? `メモ：${s.note}` : '')
    nav.append(prev, note, next)
    r.append(bar, page, nav)
  }

  function onKey(e) {
    if (!deck) return
    if (e.key === 'Escape') hide()
    else if (e.key === 'ArrowRight' && at < deck.slides.length - 1) { at += 1; draw() }
    else if (e.key === 'ArrowLeft' && at > 0) { at -= 1; draw() }
  }

  function show(d) {
    deck = d
    at = 0
    root().hidden = false
    draw()
    document.addEventListener('keydown', onKey)
  }
  function hide() {
    deck = null
    root().hidden = true
    root().replaceChildren()
    document.removeEventListener('keydown', onKey)
  }
  return { show, hide }
})()
