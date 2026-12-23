/**
 * "Sent" rests on what the site shows (owner decision 2026-12-23): a write whose answer is a page (HTML, 2xx) is told
 * done only when the page after it does not show the same form still holding what was entered, nor an error. A site
 * like Google Forms answers 200 with its form and an error message when something was wrong: by the answer's number
 * alone that read as 「送りました」.
 *
 * One module, easy to follow and to remove: the probe the window runs before the send and after the page settled
 * (`BROWSER_AFTER_SEND_SCRIPT`, the window's isolated world), its strict reader, and the one rule (`judgeAfterSend`).
 * Knows no site: the signs are the page's own form fields and the error marks pages use for assistive technology
 * (`aria-invalid`, `role=alert`). Pure: no Electron, no Node.
 *
 * The probe never keeps what a field holds as text: each value is reduced to a short digest in the page (the same
 * function before and after), so nothing the person typed travels further than this comparison.
 */

/** A page as the probe saw it: its address (path), its visible fields (by name, with a digest of what each holds), errors. */
export interface AfterSendProbe {
  path: string
  /** Visible, editable fields with something in them: `name` (label, name or id) and a digest of the value. */
  fields: Array<{ name: string; held: string }>
  /** Fields the page marks wrong (`aria-invalid="true"`). */
  invalid: number
  /** Alerts with words that say something went wrong (role=alert / aria-live=assertive). */
  errors: number
  /** Notices with words that say it was taken (role=status / role=alert / aria-live): 保存しました, 送信しました… */
  taken: number
}

export const BROWSER_AFTER_SEND_LIMITS = Object.freeze({ fields: 200, name: 120 })

/**
 * Words of an alert that say something went wrong (generic, no site's): an error, a failure, a required or invalid entry.
 * Only inside an alert: a form's own 「* 必須」 marks are not alerts.
 */
const ERROR_WORDS = 'エラー|失敗|できませんでした|入力してください|選択してください|必須|正しく|誤り|無効|error|fail|invalid|required|incorrect|problem'

/** Words of a notice that say the site took it (generic): saved, sent, registered, updated, received, done, thanks. */
const TAKEN_WORDS = '(保存|送信|登録|更新|受付|受け付け|申請|追加|変更|作成|記録)(しました|されました|が完了|完了)|ありがとうございま|saved|submitted|updated|created|received|thank you|success'

/** The probe (the window's isolated world): JSON of `AfterSendProbe`. */
export const BROWSER_AFTER_SEND_SCRIPT = `(() => {
  const MAX = ${BROWSER_AFTER_SEND_LIMITS.fields}, NAME = ${BROWSER_AFTER_SEND_LIMITS.name}
  const visible = el => { const r = el.getClientRects(); if (!r || r.length === 0) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' }
  const clean = s => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, NAME)
  // A short digest of a value (FNV-1a, 32 bits): equal values give equal digests; the value itself never leaves.
  const digest = s => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 } return h.toString(16) }
  const nameOf = el => {
    const by = el.getAttribute('aria-labelledby')
    const labelled = by ? by.split(/\\s+/).map(id => document.getElementById(id)).filter(Boolean).map(n => n.textContent).join(' ') : ''
    const label = el.id ? document.querySelector('label[for="' + (window.CSS && CSS.escape ? CSS.escape(el.id) : el.id.replace(/["\\\\]/g, '\\\\$&')) + '"]') : null
    return clean(el.getAttribute('aria-label') || labelled || (label && label.textContent) || (el.closest('label') && el.closest('label').textContent) || el.getAttribute('name') || el.id || el.getAttribute('placeholder'))
  }
  const fields = []
  for (const el of document.querySelectorAll('input, textarea, select, [contenteditable=""], [contenteditable=true], [role=radio][aria-checked=true], [role=checkbox][aria-checked=true]')) {
    if (fields.length >= MAX) break
    if (!visible(el)) continue
    const tag = el.tagName.toLowerCase()
    const type = (el.getAttribute('type') || '').toLowerCase()
    if (tag === 'input' && ['hidden', 'password', 'file', 'submit', 'button', 'reset', 'image'].includes(type)) continue
    let value
    if (tag === 'input' && (type === 'checkbox' || type === 'radio')) value = el.checked ? 'on' : ''
    else if (tag === 'input' || tag === 'textarea' || tag === 'select') value = String(el.value || '')
    else if (el.getAttribute('role')) value = 'on'
    else value = String(el.innerText || '')
    value = value.trim()
    if (!value) continue
    fields.push({ name: nameOf(el), held: digest(value) })
  }
  const invalid = document.querySelectorAll('[aria-invalid="true"]').length
  const re = new RegExp(${JSON.stringify(ERROR_WORDS)}, 'i')
  let errors = 0
  for (const a of document.querySelectorAll('[role=alert], [aria-live=assertive]')) if (visible(a) && re.test(a.textContent || '')) errors++
  const ok = new RegExp(${JSON.stringify(TAKEN_WORDS)}, 'i')
  let taken = 0
  for (const a of document.querySelectorAll('[role=status], [role=alert], [aria-live]')) if (visible(a) && ok.test(a.textContent || '') && !re.test(a.textContent || '')) taken++
  return JSON.stringify({ path: location.pathname, fields, invalid, errors, taken })
})()`

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const count = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : null)

/** The probe's answer, read strictly; null when it is not one. */
export function readAfterSendProbe(text: unknown): AfterSendProbe | null {
  let v: unknown
  try { v = typeof text === 'string' ? JSON.parse(text) : null } catch { return null }
  if (!isMap(v) || typeof v.path !== 'string' || !Array.isArray(v.fields)) return null
  const invalid = count(v.invalid)
  const errors = count(v.errors)
  const taken = count(v.taken)
  if (invalid === null || errors === null || taken === null) return null
  const fields: AfterSendProbe['fields'] = []
  for (const f of v.fields.slice(0, BROWSER_AFTER_SEND_LIMITS.fields)) {
    if (!isMap(f) || typeof f.name !== 'string' || typeof f.held !== 'string' || !/^[0-9a-f]{1,8}$/.test(f.held)) return null
    fields.push({ name: f.name.slice(0, BROWSER_AFTER_SEND_LIMITS.name), held: f.held })
  }
  return { path: v.path.slice(0, 2000), fields, invalid, errors, taken }
}

/** Whether the site's answer is a page (`text/html`, `application/xhtml+xml`) with something in it. */
export function isPageAnswer(headers: ReadonlyArray<readonly [string, string]> | undefined, body: string | null | undefined): boolean {
  const type = (headers ?? []).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? ''
  const media = type.split(';')[0].trim().toLowerCase()
  return (media === 'text/html' || media === 'application/xhtml+xml') && typeof body === 'string' && body.trim() !== ''
}

/**
 * The one rule: `unclear` when the page after the send shows an error (one more than before it), or could not be read; `sent` when it shows a
 * notice, new since the send, that the site took it (an edit page that keeps its values and says 「保存しました」); otherwise `unclear` when
 * the same form still holds what was entered (at least half of the fields that held something before, and at least
 * one), else `sent` (the form gone or cleared, the page moved on).
 */
export function judgeAfterSend(before: AfterSendProbe | null, after: AfterSendProbe | null): 'sent' | 'unclear' {
  if (!after) return 'unclear'
  // An alert the page showed already before the send (a standing 「* は必須です」 note) is not this send's error.
  if (after.invalid > 0 || after.errors > (before?.errors ?? 0)) return 'unclear'
  // Only a notice that was not there before the send speaks for it (one left from an earlier save does not: Codex review).
  if (after.taken > (before?.taken ?? 0)) return 'sent'
  if (!before || before.fields.length === 0) return 'sent'
  const kept = new Set(after.fields.map(f => `${f.name}\n${f.held}`))
  const still = before.fields.filter(f => kept.has(`${f.name}\n${f.held}`)).length
  return still >= 1 && still * 2 >= before.fields.length ? 'unclear' : 'sent'
}
