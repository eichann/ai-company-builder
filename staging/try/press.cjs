// The one press the trial's door may make on a browser card (`pnpm try ui press-practice "<label>"`,
// staging/README.md), and only where it concerns the practice site the trial serves itself (owner decision
// 2026-12-29: 「試し場の練習用の画面に限って」). The app's own guards are untouched: the card counts a press only
// with its window in front and the button in plain sight a moment (useSettledPress); here the focus is
// emulated for the length of the command, and the check of what the card sends to and the press are one run
// of script, so nothing on the card can change between them.
//
// Anything not positively the practice site is refused. CommonJS with no dependency: the Electron preload
// loads it (control.cjs), and the tests use the same functions.
'use strict'

/** `.test` is reserved (RFC 6761): the name can never be a real site's. The app is pointed at the local port (lib.mjs). */
const PRACTICE = Object.freeze({ host: 'shinsei.practice.test', port: 14120 })

/** The card's own words for where it sends, and how it begins to say a press did not count (client/shared/browser-line-writes.ts; a test renders the real cards). */
const WORDS = Object.freeze({ sendsTo: '送り先', address: '送る先のアドレス', notYet: 'まだ' })

const parsed = url => { try { return new URL(url) } catch { return null } }

function isPracticeAddress(url) {
  const u = parsed(url)
  return Boolean(u) && u.protocol === 'https:' && u.hostname === PRACTICE.host && u.port === '' && u.username === '' && u.password === ''
}

/** Only the host is said: a real site's addresses never go into a message. */
const hostOf = url => parsed(url)?.host || '読めない住所'

/**
 * Why the windows open now do not let a press through, or null: every page that is not the app's own must be
 * the practice site, frames included, and one such window must be open.
 */
function windowsProblem(contents, isApp) {
  let sites = 0
  for (const wc of contents) {
    if (wc.isDestroyed()) continue
    const url = wc.getURL()
    if (url.startsWith('devtools://') || isApp(wc)) continue
    if (!isPracticeAddress(url)) return `練習用でない画面が開いています（${hostOf(url)}）。閉じてから押してください`
    // An empty frame has its parent's address, checked above.
    const other = wc.mainFrame.framesInSubtree.find(f => f.url !== 'about:blank' && f.url !== 'about:srcdoc' && f.url !== '' && !isPracticeAddress(f.url))
    if (other) return `練習用のサイトの中に、ほかの場所の画面があります（${hostOf(other.url)}）`
    sites++
  }
  return sites ? null : '練習用のサイトの窓が開いていません'
}

/**
 * Runs in the app's page. Finds the one card button named `label`, reads from that card where it sends, and
 * presses it in the same run. `same`: the card as first seen; another content is never pressed.
 */
async function inCardPress({ label, host, words, same }) {
  const shown = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'
  const clean = s => (s ?? '').replace(/\s+/g, ' ').trim()
  const buttons = [...document.querySelectorAll('[data-write-phase] button')].filter(b => shown(b) && clean(b.textContent) === label)
  if (buttons.length !== 1) return { refused: buttons.length ? `「${label}」のボタンが${buttons.length}個あって、どれか決められません` : `ブラウザ操作のカードに「${label}」のボタンがありません` }
  const button = buttons[0]
  const card = button.closest('[data-write-phase]')

  const sendsTo = [...card.querySelectorAll('[data-fact]')]
    .filter(f => clean(f.querySelector('dt')?.textContent) === words.sendsTo)
    .map(f => clean(f.querySelector('dd')?.firstElementChild?.textContent))
  const addresses = [...card.querySelectorAll('details p')].filter(p => clean(p.textContent) === words.address).map(p => clean(p.nextElementSibling?.textContent))
  if (!sendsTo.length && !addresses.length) return { refused: 'カードに送り先が書かれていないので、押しません' }
  if (!sendsTo.every(s => s === host) || !addresses.every(a => a.startsWith(`${host}/`))) return { refused: `カードの送り先が練習用のサイト（${host}）ではありません` }

  // Status lines come and go with presses; everything else is what is being pressed on.
  const copy = card.cloneNode(true)
  for (const el of copy.querySelectorAll('[role=status]')) el.remove()
  const content = copy.textContent
  if (same !== undefined && content !== same) return { refused: '確かめたあとでカードの中身が変わりました。もう一度見てから押してください' }

  if (button.disabled) return { refused: `「${label}」はいま押せない状態です` }
  if (button.getAttribute('aria-disabled') === 'true') {
    button.scrollIntoView({ block: 'center' })
    return { waiting: true, content }
  }
  button.click()
  await new Promise(resolve => setTimeout(resolve, 300))
  // Pressed again only when the card itself says this one did not count (「まだ…」: a value not shown yet). A press
  // that counted takes the button away or holds it; anything else is never pressed twice.
  const notCounted = button.isConnected && !button.disabled && [...card.querySelectorAll('[role=status]')].some(el => clean(el.textContent).startsWith(words.notYet))
  return notCounted ? { waiting: true, content } : { pressed: true, sendsTo: host }
}

/** A button of a browser card that the plain `click` / `press` of the door leave alone (stopping is always allowed). */
const CARD_BUTTONS = '[data-write-phase] button, [data-plan-state] button'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * The command: `appWc` is the app's page, `contents()` every page open now. The focus is emulated so that the
 * card counts the press without the window taking the front.
 */
async function pressPractice({ appWc, contents, isApp, label, tries = 60, wait = sleep }) {
  if (!label) throw new Error('押すボタンの名前を書いてください（例: pnpm try ui press-practice "任せる"）')
  const check = () => { const why = windowsProblem(contents(), isApp); if (why) throw new Error(why) }
  check()
  const dbg = appWc.debugger
  const attached = !dbg.isAttached()
  if (attached) dbg.attach('1.3')
  try {
    await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
    appWc.setBackgroundThrottling(false)
    let same
    for (let i = 0; i < tries; i++) {
      check()
      const arg = { label, host: PRACTICE.host, words: WORDS, same }
      const result = await appWc.mainFrame.executeJavaScript(`(${inCardPress})(${JSON.stringify(arg)})`, true)
      if (result.refused) throw new Error(result.refused)
      if (result.pressed) return { ok: true, pressed: label, sendsTo: result.sendsTo }
      same = result.content
      await wait(400)
    }
    throw new Error(`「${label}」を押しても数えられませんでした（ボタンや値が画面に出ていないかもしれません。pnpm try ui shot で確かめ、pnpm try ui front をしてからもう一度）`)
  } finally {
    appWc.setBackgroundThrottling(true)
    await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {})
    if (attached) dbg.detach()
  }
}

module.exports = { PRACTICE, WORDS, CARD_BUTTONS, isPracticeAddress, windowsProblem, inCardPress, pressPractice }
