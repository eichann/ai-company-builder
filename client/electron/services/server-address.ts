// Which server address this computer may use, decided in main (audit 2026-12-05 High #3): the
// renderer only proposes one. An address is used when it is the origin alone (no user name,
// password, path, query or fragment), https (http only on this computer: a server the member
// runs themselves), not inside a private network (an IP or a name that resolves there; this
// computer's own name aside), and the server answers `/api/config` as ACB without a redirect,
// quickly. Both the typed address (features/settings/server-address-ipc.ts) and the invitation
// link (features/app-link) go through here; the change itself also asks the member
// (`confirmServerChange`). No Electron here: the dialog comes in as a port.

import { isIP } from 'node:net'
import { lookup as dnsLookup } from 'node:dns/promises'

/** http is allowed only for these hosts (URL.hostname spelling). */
export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]'])

const MAX_ADDRESS_LENGTH = 2048
/** The whole check of one address (name lookup and `/api/config`) gives up after this. */
export const SERVER_CHECK_TIMEOUT_MS = 5_000

export const SERVER_ADDRESS_INVALID = 'アドレスの形が正しくありません。招待のメールのページか、管理者から聞いたアドレスをそのまま入れてください。'
export const SERVER_ADDRESS_NOT_HTTPS = '「https://」で始まるアドレスだけ使えます。'
export const SERVER_ADDRESS_PRIVATE = 'このアドレスは社内ネットワークの中を指しているため、アプリからはつなぎません。管理者に、招待のメールのアドレスを確かめてください。'
export const SERVER_NOT_ACB = 'このアドレスにつながらないか、AI Company Builder のサーバーではありません。アドレスとインターネットの接続を確かめてください。'

export type AddressVerdict = { ok: true; origin: string } | { ok: false; error: string }

/** The origin of an address the app may use, or why not (no network: the shape only). */
export function serverOrigin(raw: unknown): AddressVerdict {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_ADDRESS_LENGTH) return { ok: false, error: SERVER_ADDRESS_INVALID }
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return { ok: false, error: SERVER_ADDRESS_INVALID }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, error: SERVER_ADDRESS_INVALID }
  if (url.username || url.password) return { ok: false, error: SERVER_ADDRESS_INVALID }
  // The origin alone (a trailing slash is the same address).
  if (url.pathname.replace(/\/+$/, '') !== '' || url.search || url.hash) return { ok: false, error: SERVER_ADDRESS_INVALID }
  if (url.protocol === 'http:' && !LOOPBACK_HOSTS.has(url.hostname)) return { ok: false, error: SERVER_ADDRESS_NOT_HTTPS }
  return { ok: true, origin: url.origin }
}

function ipv4Private(ip: string): boolean {
  const [a, b, c] = ip.split('.').map(Number)
  return a === 0 || a === 10 || a === 127 || a >= 224 // this network, private, loopback, multicast and reserved
    || (a === 100 && b >= 64 && b <= 127) // carrier-grade NAT
    || (a === 169 && b === 254) // link-local (cloud metadata)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && c === 0)
    || (a === 198 && (b === 18 || b === 19)) // benchmarking
}

/** An address inside a private, loopback, link-local or otherwise non-public network. */
export function isPrivateAddress(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, '').toLowerCase()
  const kind = isIP(bare)
  if (kind === 4) return ipv4Private(bare)
  if (kind !== 6) return true // not an address: never treated as public
  const mapped = bare.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return ipv4Private(mapped[1])
  if (bare.startsWith('::ffff:')) return true // the hex spelling of a mapped address
  if (bare === '::' || bare === '::1') return true
  const first = parseInt(bare.split(':')[0] || '0', 16)
  return (first & 0xfe00) === 0xfc00 // unique local fc00::/7
    || (first & 0xffc0) === 0xfe80 // link-local fe80::/10
    || (first & 0xff00) === 0xff00 // multicast
}

export type LookupAll = (host: string) => Promise<Array<{ address: string }>>

const lookupAll: LookupAll = host => dnsLookup(host, { all: true })

/** Whether the origin's host is public (this computer's own names are allowed; they passed `serverOrigin`). */
async function hostVerdict(origin: string, lookup: LookupAll): Promise<AddressVerdict> {
  const { hostname } = new URL(origin)
  if (LOOPBACK_HOSTS.has(hostname)) return { ok: true, origin }
  if (isIP(hostname.replace(/^\[|\]$/g, ''))) return isPrivateAddress(hostname) ? { ok: false, error: SERVER_ADDRESS_PRIVATE } : { ok: true, origin }
  let addresses: Array<{ address: string }>
  try {
    addresses = await lookup(hostname)
  } catch {
    return { ok: false, error: SERVER_NOT_ACB }
  }
  if (addresses.length === 0) return { ok: false, error: SERVER_NOT_ACB }
  if (addresses.some(entry => isPrivateAddress(entry.address))) return { ok: false, error: SERVER_ADDRESS_PRIVATE }
  return { ok: true, origin }
}

export interface ServerCheckDeps {
  /** Name resolution (default: the system's, every address). */
  lookup?: LookupAll
  /** Default: the global fetch. */
  fetch?: typeof fetch
  timeoutMs?: number
}

export type ServerCheck =
  | { valid: true; origin: string; serverName: string; version?: string }
  | { valid: false; error: string }

/**
 * The whole check of an address the renderer proposed: shape, public host, and an ACB answer at
 * `<origin>/api/config` (no redirect followed, `SERVER_CHECK_TIMEOUT_MS`). Main fetches nothing
 * else and nothing before the shape and the host passed.
 */
export async function checkServerAddress(raw: unknown, deps: ServerCheckDeps = {}): Promise<ServerCheck> {
  const shape = serverOrigin(raw)
  if (!shape.ok) return { valid: false, error: shape.error }
  // One deadline for the lookup and the request (a timer of its own: it also ends a lookup that never answers).
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')) }, deps.timeoutMs ?? SERVER_CHECK_TIMEOUT_MS)
  })
  deadline.catch(() => {})
  const { signal } = controller
  try {
    const host = await Promise.race([hostVerdict(shape.origin, deps.lookup ?? lookupAll), deadline])
    if (!host.ok) return { valid: false, error: host.error }
    const doFetch = deps.fetch ?? fetch
    const response = await Promise.race([doFetch(`${shape.origin}/api/config`, { signal, redirect: 'error' }), deadline])
    if (!response.ok) return { valid: false, error: SERVER_NOT_ACB }
    const data = await Promise.race([response.json(), deadline]) as { success?: unknown; data?: { name?: unknown; version?: unknown } } | null
    if (data?.success !== true || data.data?.name !== 'AI Company Builder') return { valid: false, error: SERVER_NOT_ACB }
    const version = typeof data.data.version === 'string' ? data.data.version : undefined
    return { valid: true, origin: shape.origin, serverName: 'AI Company Builder', ...(version ? { version } : {}) }
  } catch {
    return { valid: false, error: SERVER_NOT_ACB }
  } finally {
    clearTimeout(timer)
  }
}

/** The subset of a native message box the question needs (electron-adapter.ts createMessageBoxHost). */
export interface ServerChangeBox {
  showMessageBox(options: {
    type: 'warning'
    buttons: string[]
    defaultId: number
    cancelId: number
    title: string
    message: string
    detail: string
  }): Promise<{ response: number }>
}

/** Asks the member, in main, before this computer's server becomes `next`; true only on ［変える］/［つなぐ］. */
export type ConfirmServerChange = (next: string, previous: string) => Promise<boolean>

export function serverChangeMessage(next: string, previous: string): { message: string; detail: string; confirm: string } {
  if (!previous) {
    return {
      message: `接続先のサーバーを ${next} にします。`,
      detail: 'このあと、このアドレスにメールアドレスとパスワードを送ってログインします。招待のメールや管理者から聞いたアドレスと同じか確かめてください。',
      confirm: 'つなぐ',
    }
  }
  return {
    message: `接続先のサーバーを ${next} に変えます。今のログインは終わります。`,
    detail: `今の接続先: ${previous}\n変えたあとは、新しいサーバーでもう一度ログインします。心当たりがなければ［キャンセル］を押してください。`,
    confirm: '変える',
  }
}

export function createServerChangeConfirm(box: ServerChangeBox): ConfirmServerChange {
  return async (next, previous) => {
    const { message, detail, confirm } = serverChangeMessage(next, previous)
    // A change of a configured server defaults to ［キャンセル］: nobody switches it by pressing Enter.
    const { response } = await box.showMessageBox({
      type: 'warning',
      buttons: ['キャンセル', confirm],
      defaultId: previous ? 0 : 1,
      cancelId: 0,
      title: '接続先のサーバー',
      message,
      detail,
    })
    return response === 1
  }
}

/** The same server (trailing slashes aside; '' is none). */
export function sameServer(a: string, b: string): boolean {
  const bare = (url: string) => url.replace(/\/+$/, '')
  return bare(a) !== '' && bare(a) === bare(b)
}
