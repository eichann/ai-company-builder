// これを外すと起きる事故：練習用のつなぎ先に、本物のお客さんの鍵が送られる。決まった名前の欄しか見ていなかった（#1280）
/**
 * An opened credential, and the one way it goes into a request (.claude/rules/key-broker.md).
 *
 * `OpenedSecret` is a key, token or client secret in the open, on its way to a service. Code holds it but cannot
 * read it: there is no getter, and in a string, a log line or JSON it shows as `[secret]`. It is made only here —
 * `openSealed` (the key broker's vault opening what it stored) and `secretNotYetSealed` (one a service just answered
 * with, or one an admin is registering; its callers are listed in tests/unit/opened-secret.test.ts) — and a cast into it
 * elsewhere is a lint error (shared/guardrails/gates.mjs).
 *
 * The only way its value leaves is into an outgoing request, through `withSecretHeader` / `formWithSecrets`, and each
 * of them writes down where it put it (`SecretsPlaced`, which every `UpstreamRequest` carries). So the practice copy's
 * check (adapters/upstream-practice.ts) sees every place a key went, whatever the header is called: nobody declares
 * it by hand (before, `credentialHeaders` listed the names, and a new header name could be missed — #1280).
 *
 * Signing keys that are never sent (a webhook endpoint's, Slack's signing secret, a PKCE verifier) are not opened as
 * this: the vault's `openSigningKey` gives them as text.
 */
import { BROKER_KEY_SLOT, isPracticeSecret } from '../../shared/core/key-broker'
import { isPracticeGoogleSecret } from '../../shared/core/google'
import { isPracticeSlackSecret } from '../../shared/core/slack'
import type { SealedSecret, SecretCipher, SecretContext } from './secret-cipher'

declare const opened: unique symbol
declare const placed: unique symbol

/** An opened credential: held, passed on, put into a request here — never read. */
export interface OpenedSecret {
  readonly [opened]: true
}

/** Where the request's credentials went: each header name (lower case) and form field, with the value put there. */
export interface SecretsPlaced {
  readonly [placed]: true
}

/** Where one credential went. */
export type SecretPlace = { in: 'header'; name: string } | { in: 'form'; field: string }

const values = new WeakMap<object, string>()
const placements = new WeakMap<object, ReadonlyArray<{ place: SecretPlace; value: string }>>()
const HIDDEN = '[secret]'

function make(value: string): OpenedSecret {
  const secret = Object.freeze({
    toString: () => HIDDEN,
    toJSON: () => HIDDEN,
    [Symbol.toPrimitive]: () => HIDDEN,
    [Symbol.for('nodejs.util.inspect.custom')]: () => HIDDEN,
  })
  values.set(secret, value)
  return secret as unknown as OpenedSecret
}

function valueOf(secret: OpenedSecret): string {
  const value = values.get(secret)
  // Only a value made here gets this far (the type cannot be made elsewhere without a cast, which lint refuses);
  // this is the runtime side of the same rule.
  if (value === undefined) throw new TypeError('not an opened secret')
  return value
}

/**
 * Staging only: every key put into any request since the practice redirect was set up, so a key whose record was
 * dropped (a second `withSecretHeader` without `before`, headers copied from another request) is still recognised in
 * a header going to the practice copy. Never on in production: `rememberPlacedKeys` is called only by the practice way
 * out (adapters/upstream-practice.ts), which exists only on staging. Bounded; the oldest is forgotten first.
 */
let remembered: Set<string> | null = null
const REMEMBER_MAX = 10_000

export function rememberPlacedKeys(): void {
  remembered ??= new Set()
}

function remember(value: string): void {
  if (!remembered || value.length === 0) return
  remembered.delete(value)
  remembered.add(value)
  if (remembered.size > REMEMBER_MAX) remembered.delete(remembered.values().next().value!)
}

function makePlaced(list: ReadonlyArray<{ place: SecretPlace; value: string }>): SecretsPlaced {
  for (const x of list) remember(x.value)
  const p = Object.freeze({ toString: () => HIDDEN, toJSON: () => HIDDEN, [Symbol.for('nodejs.util.inspect.custom')]: () => HIDDEN })
  placements.set(p, Object.freeze([...list]))
  return p as unknown as SecretsPlaced
}

/** The vault opens what it sealed (services/broker-vault.ts is the only caller). */
export async function openSealed(cipher: SecretCipher, sealed: SealedSecret, context: SecretContext): Promise<OpenedSecret> {
  return make(await cipher.open(sealed, context))
}

/** The vault seals a credential it is given opened (a refresh token a service answered with). */
export function sealOpened(cipher: SecretCipher, secret: OpenedSecret | string, context: SecretContext): Promise<SealedSecret> {
  return cipher.seal(typeof secret === 'string' ? secret : valueOf(secret), context)
}

/**
 * A credential that did not come out of the vault: a token a service just answered with (Google's, Slack's token
 * endpoint), or a key an admin is registering (checked against the service before it is sealed). Its callers are a
 * fixed list (tests/unit/opened-secret.test.ts).
 */
export function secretNotYetSealed(value: string): OpenedSecret {
  return make(value)
}

/** Which practice copy's keys: the key broker's (`pat-fake-…`), Google's or Slack's. */
export type PracticeKind = 'broker' | 'google' | 'slack'

/** The practice copies' own kinds of key: true when this is one (adapters/upstream-practice.ts, and the callers' own checks). */
export function isPracticeKeyOf(service: PracticeKind, secret: OpenedSecret): boolean {
  const value = valueOf(secret)
  return service === 'google' ? isPracticeGoogleSecret(value) : service === 'slack' ? isPracticeSlackSecret(value) : isPracticeSecret(value)
}

/** Whether a service's answer (a header, a redirect) holds the credential, so it is not passed on. */
export function holdsSecret(text: string, secret: OpenedSecret): boolean {
  const value = valueOf(secret)
  return value.length > 0 && text.includes(value)
}

/** A service's answer with the credential replaced by `[hidden]` wherever it appears. */
export function hideSecret(text: string, secret: OpenedSecret): string {
  const value = valueOf(secret)
  return value ? text.split(value).join('[hidden]') : text
}

/** No credential in this request. */
export const noSecrets: SecretsPlaced = makePlaced([])

/**
 * The headers with `secret` in header `name` (written as `format`, whose `{key}` is the secret: `Bearer {key}`), and
 * where it went added to `before`. Any header of that name in another case is replaced.
 */
export function withSecretHeader(headers: Readonly<Record<string, string>>, name: string, secret: OpenedSecret, format = BROKER_KEY_SLOT, before: SecretsPlaced = noSecrets): { headers: Record<string, string>; secrets: SecretsPlaced } {
  const lower = name.toLowerCase()
  if (format.split(BROKER_KEY_SLOT).length !== 2) throw new TypeError('a credential format has the {key} slot once')
  const [head, tail] = format.split(BROKER_KEY_SLOT)
  const value = `${head}${valueOf(secret)}${tail ?? ''}`
  const out: Record<string, string> = {}
  for (const [h, v] of Object.entries(headers)) if (h.toLowerCase() !== lower) out[h] = v
  out[lower] = value
  return { headers: out, secrets: makePlaced([...listOf(before), { place: { in: 'header', name: lower }, value: valueOf(secret) }]) }
}

/** A form body (`application/x-www-form-urlencoded`) of `plain` fields and `secrets`, and where the secrets went. */
export function formWithSecrets(plain: Readonly<Record<string, string>>, secrets: Readonly<Record<string, OpenedSecret>>, before: SecretsPlaced = noSecrets): { body: Uint8Array; secrets: SecretsPlaced } {
  const form = new URLSearchParams(plain)
  const list = [...listOf(before)]
  for (const [field, secret] of Object.entries(secrets)) {
    form.set(field, valueOf(secret))
    list.push({ place: { in: 'form', field }, value: valueOf(secret) })
  }
  return { body: new TextEncoder().encode(form.toString()), secrets: makePlaced(list) }
}

function listOf(p: SecretsPlaced): ReadonlyArray<{ place: SecretPlace; value: string }> {
  const list = placements.get(p)
  if (!list) throw new TypeError('not a record of placed secrets')
  return list
}

/** Where the request's credentials went (no values). */
export function placesOf(p: SecretsPlaced): SecretPlace[] {
  return listOf(p).map(x => ({ ...x.place }))
}

/**
 * The practice copy's question (adapters/upstream-practice.ts): may this request go there? No when
 * - the record of placed secrets was not made here;
 * - a placed credential is not that service's practice key (headers and form fields);
 * - a header a credential was placed in (any spelling of its name) no longer holds it (replaced afterwards);
 * - a placed credential shows up in a header it was not placed in (copied out of the header it was put in);
 * - any header holds a key put into some request before that is not a practice key (`rememberPlacedKeys`): a record
 *   dropped or headers copied from another request do not hide it.
 */
export function practiceRequestProblem(p: SecretsPlaced, service: PracticeKind, headers: Readonly<Record<string, string>>): 'not-recorded' | 'real-secret' | 'secret-elsewhere' | null {
  const list = placements.get(p)
  if (!list) return 'not-recorded'
  const practice = (v: string) => (service === 'google' ? isPracticeGoogleSecret(v) : service === 'slack' ? isPracticeSlackSecret(v) : isPracticeSecret(v))
  if (list.some(x => !practice(x.value))) return 'real-secret'
  const inHeaders = list.flatMap(x => (x.place.in === 'header' ? [{ name: x.place.name, value: x.value }] : []))
  for (const [h, v] of Object.entries(headers)) {
    const name = h.toLowerCase()
    const placedHere = inHeaders.filter(x => x.name === name)
    if (placedHere.some(x => !v.includes(x.value))) return 'secret-elsewhere'
    if (placedHere.length === 0 && list.some(x => x.value.length > 0 && v.includes(x.value))) return 'secret-elsewhere'
    if (remembered) for (const known of remembered) if (!practice(known) && v.includes(known)) return 'real-secret'
  }
  return null
}
