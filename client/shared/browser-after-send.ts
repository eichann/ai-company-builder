/**
 * "Sent" rests on what the site shows (owner decision 2026-12-23): a write sent by a page load (a form's own send) whose
 * answer is a page is judged from the page after it, against the page before it. Three results, so no guess is stated
 * as fact (independent review of #1644):
 * - `unclear` — evidence against: an error newly shown (an alert, a field newly marked wrong, a page dialog), a sign-in
 *   page, the same form back holding what this run entered, a confirmation step's form followed by a filled form, or a
 *   page that could not be read (`why: 'unread'`). The write is unknown, the run sends nothing more, the card asks.
 * - `taken` — evidence for: a sentence, new since the send, that says the site took it (保存しました, 送信しました…), and
 *   nothing against. Evidence against always wins.
 * - `accepted` — neither: the site took the request and the page proves nothing more (a plain page, a confirmation page
 *   before the real send, a maintenance or captcha page). The run goes on as before; the words claim only that.
 *
 * One module, easy to follow and to remove: the probe the window runs in its isolated world (`BROWSER_AFTER_SEND_SCRIPT`),
 * its strict reader and the one rule (`judgeAfterSend`). Knows no site. Pure: no Electron, no Node.
 *
 * What leaves the page: per text field a key (its `name`, else `id`, else `aria-label`, else its kind and position —
 * never a label's text, which may wrap the field and its typed text) and a 32-bit digest of its value; counts. A short
 * value can be guessed from its digest by trying candidates: the probe's answer stays in the app's memory for this one
 * comparison and is never logged, stored or sent.
 */

/** One text field that holds something: `key` names it (never its label's text), `held` is a digest of its value. */
export interface AfterSendField { key: string; held: string; entered: boolean }

/** A page as the probe saw it (the main frame and its same-origin frames). */
export interface AfterSendProbe {
  /** Visible text fields with something in them; `entered`: its value is not the one the page came with. */
  fields: AfterSendField[]
  /** Forms with only hidden fields (a confirmation step's form). */
  hiddenForms: number
  /** Visible fields the page marks wrong (`aria-invalid="true"`). */
  invalid: number
  /** Visible alerts (role=alert / aria-live=assertive) whose words say something went wrong. */
  errors: number
  /** Sentences on the page that say the site took it (and are not negated, a draft, or an error). */
  taken: number
}

export type AfterSendVerdict = { kind: 'taken' } | { kind: 'accepted' } | { kind: 'unclear'; why: 'page' | 'unread' }

export const BROWSER_AFTER_SEND_LIMITS = Object.freeze({ fields: 200, key: 120, text: 30_000, frames: 10 })

/** Words that say something went wrong (generic, no site's). */
const ERROR_WORDS = 'エラー|失敗|できませんでした|入力してください|選択してください|必須|正しく|誤り|無効|error|fail|invalid|required|incorrect|problem'
/** Words that say the site took it (generic): saved, sent, registered, updated, received, done, thanks. */
const TAKEN_WORDS = '(保存|送信|登録|更新|受付|受け付け|申請|追加|変更|作成|記録|回答)(しました|されました|が完了|を完了|完了)|ありがとうございま|saved|submitted|updated|created|received|thank you|success'
/** Words that turn a sentence of TAKEN_WORDS around: negated, a draft, already done before, not finished. */
const NOT_WORDS = 'ません|ない|できず|できなかった|未完了|下書き|一時保存|まだ|すでに|既に|\\bnot\\b|n\'t|cannot|unable|unsuccess|already|draft|failed'

const errorRe = new RegExp(ERROR_WORDS, 'i')
const takenRe = new RegExp(TAKEN_WORDS, 'i')
const notRe = new RegExp(NOT_WORDS, 'i')

/** Whether a sentence says the site took it (the same rule as the probe's, for a page dialog's text). */
export const saysTaken = (s: string): boolean => takenRe.test(s) && !notRe.test(s) && !errorRe.test(s)
/** Whether a sentence says something went wrong, or turns a "taken" sentence around. */
export const saysWrong = (s: string): boolean => errorRe.test(s) || (takenRe.test(s) && notRe.test(s))

/** The probe (the window's isolated world): JSON of `AfterSendProbe`. */
export const BROWSER_AFTER_SEND_SCRIPT = `(() => {
  const L = ${JSON.stringify(BROWSER_AFTER_SEND_LIMITS)}
  const errorRe = new RegExp(${JSON.stringify(ERROR_WORDS)}, 'i')
  const takenRe = new RegExp(${JSON.stringify(TAKEN_WORDS)}, 'i')
  const notRe = new RegExp(${JSON.stringify(NOT_WORDS)}, 'i')
  const TEXTISH = ['', 'text', 'email', 'tel', 'url', 'search', 'number']
  const visible = el => { const r = el.getClientRects(); if (!r || r.length === 0) return false; const s = el.ownerDocument.defaultView.getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' }
  // A short digest of a value (FNV-1a, 32 bits): equal values give equal digests.
  const digest = s => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 } return h.toString(16) }
  // The main frame and its same-origin frames (bounded); a frame that cannot be read is left out.
  const docs = [document]
  for (let i = 0; i < docs.length && docs.length < L.frames; i++) {
    for (const f of docs[i].querySelectorAll('iframe, frame')) { try { if (f.contentDocument && docs.length < L.frames) docs.push(f.contentDocument) } catch {} }
  }
  const fields = []
  let hiddenForms = 0, invalid = 0, errors = 0, taken = 0
  docs.forEach((d, di) => {
    let n = 0
    for (const el of d.querySelectorAll('input, textarea, [contenteditable=""], [contenteditable=true]')) {
      const tag = el.tagName.toLowerCase()
      const type = (el.getAttribute('type') || '').toLowerCase()
      if (tag === 'input' && !TEXTISH.includes(type)) continue
      n++
      if (fields.length >= L.fields || !visible(el) || el.disabled) continue
      const control = tag === 'input' || tag === 'textarea'
      const value = String(control ? el.value : el.innerText || '').trim()
      if (!value) continue
      // Named by the page's own name or id, never by a label's text (it may wrap the field, and the field's text with it).
      const key = String(el.getAttribute('name') || el.id || el.getAttribute('aria-label') || (tag + ':' + type + ':' + n)).slice(0, L.key)
      fields.push({ key: di + ':' + key, held: digest(value), entered: control ? el.value !== el.defaultValue : true })
    }
    for (const form of d.forms) {
      const els = [...form.elements].filter(e => e.tagName.toLowerCase() !== 'fieldset' && e.tagName.toLowerCase() !== 'button' && !['submit', 'button', 'image', 'reset'].includes((e.getAttribute('type') || '').toLowerCase()))
      if (els.length > 0 && els.every(e => e.tagName.toLowerCase() === 'input' && (e.getAttribute('type') || '').toLowerCase() === 'hidden')) hiddenForms++
    }
    for (const el of d.querySelectorAll('[aria-invalid="true"]')) if (visible(el)) invalid++
    for (const a of d.querySelectorAll('[role=alert], [aria-live=assertive]')) if (visible(a) && errorRe.test(a.textContent || '')) errors++
    const text = d.body ? String(d.body.innerText || '').slice(0, L.text) : ''
    for (const s of text.split(/[。！!？?\\n]|\\.\\s/)) if (takenRe.test(s) && !notRe.test(s) && !errorRe.test(s)) taken++
  })
  return JSON.stringify({ fields, hiddenForms, invalid, errors, taken })
})()`

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const count = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : null)

/** The probe's answer, read strictly; null when it is not one. */
export function readAfterSendProbe(text: unknown): AfterSendProbe | null {
  let v: unknown
  try { v = typeof text === 'string' ? JSON.parse(text) : null } catch { return null }
  if (!isMap(v) || !Array.isArray(v.fields)) return null
  const [hiddenForms, invalid, errors, taken] = [v.hiddenForms, v.invalid, v.errors, v.taken].map(count)
  if (hiddenForms === null || invalid === null || errors === null || taken === null) return null
  const fields: AfterSendField[] = []
  for (const f of v.fields.slice(0, BROWSER_AFTER_SEND_LIMITS.fields)) {
    if (!isMap(f) || typeof f.key !== 'string' || typeof f.held !== 'string' || !/^[0-9a-f]{1,8}$/.test(f.held) || typeof f.entered !== 'boolean') return null
    fields.push({ key: f.key.slice(0, BROWSER_AFTER_SEND_LIMITS.key + 8), held: f.held, entered: f.entered })
  }
  return { fields, hiddenForms, invalid, errors, taken }
}

/** Whether the site's answer is a page (`text/html`, `application/xhtml+xml`) with something in it. */
export function isPageAnswer(headers: ReadonlyArray<readonly [string, string]> | undefined, body: string | null | undefined): boolean {
  const type = (headers ?? []).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? ''
  const media = type.split(';')[0].trim().toLowerCase()
  return (media === 'text/html' || media === 'application/xhtml+xml') && typeof body === 'string' && body.trim() !== ''
}

/**
 * The one rule (see the top). `dialogs`: the page's dialogs since the send (their text); `signIn`: the page after it
 * asks to sign in. Evidence against is looked at first and always wins.
 */
export function judgeAfterSend(before: AfterSendProbe | null, after: AfterSendProbe | null, more: { dialogs?: readonly string[]; signIn?: boolean } = {}): AfterSendVerdict {
  if (!before || !after) return { kind: 'unclear', why: 'unread' }
  const dialogs = more.dialogs ?? []
  const against = more.signIn === true
    || dialogs.some(saysWrong)
    || after.errors > before.errors
    || after.invalid > before.invalid
    || sameFormBack(before, after)
    // A confirmation step (only hidden fields) answered by a form holding values: the entry form came back.
    || (before.fields.every(f => !f.entered) && before.hiddenForms > 0 && after.fields.length > 0)
  if (against) return { kind: 'unclear', why: 'page' }
  if (after.taken > before.taken || dialogs.some(saysTaken)) return { kind: 'taken' }
  return { kind: 'accepted' }
}

/** At least half of the text fields this run entered (and at least one) hold the very same after the send. */
function sameFormBack(before: AfterSendProbe, after: AfterSendProbe): boolean {
  const entered = before.fields.filter(f => f.entered)
  const now = new Set(after.fields.map(f => `${f.key}\n${f.held}`))
  const kept = entered.filter(f => now.has(`${f.key}\n${f.held}`)).length
  return kept >= 1 && kept * 2 >= entered.length
}
