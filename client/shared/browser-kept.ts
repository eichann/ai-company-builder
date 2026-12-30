/**
 * How a file the app keeps for a later step is named (features/browser/keep-received.ts): a reference, not a path. It
 * opens nothing by itself: only the app's own attaching and the plugins' programs read what it names.
 *
 * A kept file is one thing with: the reference (its storage name, never sent anywhere), where it came from (`KeptOrigin`,
 * written by the app), the name a site is given (`keptSendName`) and what the person is shown of it (`KeptView`).
 */

import { isAttachFileName } from '../../shared/core/attach-limits'
import { shownHost } from './browser-file-words'
export const KEPT_REF_PREFIX = 'acb-kept:'
export const isKeptRef = (value: string): boolean => value.startsWith(KEPT_REF_PREFIX)

/** Where a kept file came from, as the app recorded it when it kept it (never a site's or an AI's word). */
export interface KeptOrigin {
  /** Every host that handed out this file, or a file it was made of. */
  hosts: string[]
  /** Those among them that were not the site the app was operating then. */
  elsewhere: string[]
  /** The plugin whose program made it. */
  madeBy?: { plugin: string; label: string; version: string }
  /** The program's own name for it. */
  name?: string
}

export interface KeptFile {
  /** The app's own name of it, the whole reference's end: for reading it, never for sending. */
  stored: string
  bytes: Uint8Array
  modified: string
  origin: KeptOrigin
}

/** The origin of one file made of several. */
export const joinedOrigin = (of: readonly KeptOrigin[]): Pick<KeptOrigin, 'hosts' | 'elsewhere'> => ({
  hosts: [...new Set(of.flatMap(o => o.hosts))], elsewhere: [...new Set(of.flatMap(o => o.elsewhere))],
})

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v !== '' && v.length <= max
const isHosts = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 64 && v.every(h => isText(h, 253))

/** A stored origin read back; null: not one, and the file is not used. */
export function readKeptOrigin(v: unknown): KeptOrigin | null {
  const o = v as Partial<KeptOrigin> | null
  if (!o || !isHosts(o.hosts) || !isHosts(o.elsewhere) || !o.elsewhere.every(h => o.hosts!.includes(h))) return null
  const made = o.madeBy
  if (made !== undefined && !(made && isText(made.plugin, 100) && isText(made.label, 100) && isText(made.version, 50))) return null
  if (o.hosts.length === 0 && made === undefined) return null
  if (o.name !== undefined && !(typeof o.name === 'string' && isAttachFileName(o.name))) return null
  return { hosts: o.hosts, elsewhere: o.elsewhere, ...(made ? { madeBy: made } : {}), ...(o.name !== undefined ? { name: o.name } : {}) }
}

/** The name a site is given: the program's own, else a plain one. Never the storage name (it says the host and the time). */
export const keptSendName = (file: Pick<KeptFile, 'stored' | 'origin'>): string =>
  file.origin.name ?? `受け取ったファイル.${file.stored.slice(file.stored.lastIndexOf('.') + 1)}`

/** The card's words of where it came from. */
export const keptOriginFacts = (origin: KeptOrigin): string[] => [
  ...(origin.hosts.length > 0 ? [`${origin.hosts.map(shownHost).join('と')}から受け取った物`] : []),
  ...(origin.madeBy ? [`「${origin.madeBy.label}」のプログラムが作成`] : []),
]

/** Said on the send's card when a source is not the site that was being operated. */
export const keptCaution = (name: string, origin: KeptOrigin): string | null => (origin.elsewhere.length === 0 ? null
  : `${name}には、操作していたサイトではなく${origin.elsewhere.map(shownHost).join('と')}が出した物があります。心当たりがなければ、送らないでください`)

/** What the person is shown of a kept file before it is sent: every page, or the whole text. There is no 「not shown」 form. */
export type KeptView =
  | { pages: Array<{ mediaType: 'image/jpeg' | 'image/png'; base64: string }> }
  | { text: string }

export const KEPT_VIEW_LIMITS = {
  pages: 20,
  /** One page's picture, as base64 characters (a photo of the attach limit fits). */
  page: 14 * 1024 * 1024,
  /** Every view of one run together: what the card carries. */
  run: 24 * 1024 * 1024,
  text: 200_000,
} as const

export const keptViewSize = (view: KeptView): number => ('text' in view ? view.text.length : view.pages.reduce((n, p) => n + p.base64.length, 0))

/** A view out of shape is null: the card that carries it is dropped whole. */
export function readKeptView(v: unknown): KeptView | null {
  const o = v as { pages?: unknown; text?: unknown } | null
  if (!o) return null
  if (typeof o.text === 'string') return o.text.length <= KEPT_VIEW_LIMITS.text ? { text: o.text } : null
  if (!Array.isArray(o.pages) || o.pages.length === 0 || o.pages.length > KEPT_VIEW_LIMITS.pages) return null
  const ok = o.pages.every((p: { mediaType?: unknown; base64?: unknown } | null) => !!p && (p.mediaType === 'image/jpeg' || p.mediaType === 'image/png')
    && isText(p.base64, KEPT_VIEW_LIMITS.page) && /^[A-Za-z0-9+/]+={0,2}$/.test(p.base64))
  return ok ? { pages: o.pages as Extract<KeptView, { pages: unknown }>['pages'] } : null
}

/** The kept file a reference names, for this member's company now; else why not. */
export type KeptReader = (ref: string, maxBytes: number) => Promise<KeptFile | 'not-file' | 'too-large'>
