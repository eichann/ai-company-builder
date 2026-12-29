/**
 * What a write task tried when it stopped, for the AIs that go on from there (「ブラウザ操作」).
 *
 * - `createStoppedSends`: before the person's approval every send of the page is held and failed. The operator AI is told so,
 *   with where each was going: a page whose own program sends says nowhere else what it sends to, and to the operator a page
 *   that waits for such a send looks like one that does nothing. Method and path only: never the query, a field or a value.
 * - `askSendMaterial`: in the work, a send no target of the one-off plan fits may be the very one the task needs. The app
 *   does not ask the person of every such send (a page counts and polls too): the operator says which by its number, and the
 *   app takes the address it saw itself. The person then sees the whole write and presses, or nothing goes.
 * - `workTriedWords`: the line the consultation AI reads under the stop's fixed words. Built from fixed codes alone, so
 *   nothing of the page can be in it (the member's card has the operator's own trail besides).
 *
 * Pure. No site word.
 */
import { outsideValue, type OutsideValue } from '../../shared/core/outside-text'
import { browserRunWriteMethod } from '../../shared/core/browser-run-log'
import { BROWSER_REFUSAL_WORDS, BROWSER_TRAIL_WORDS, type TriedAction } from './browser-operator-trail'
import type { HeldWriteShape, HeldWriteProblem } from './browser-frame-writes'

/** The most the operator is told of (a page that keeps asking the same is one line). */
export const STOPPED_SENDS_MAX = 10

export interface StoppedSend {
  method: string
  /** Null: another host's, or not an address. */
  path: string | null
  /** After which of the operator's actions it came last (its history's number; 0: before any). */
  afterAction: number
  /** Approval would not let it go either: why, in the app's fixed words. */
  never?: string
}

const NEVER: Readonly<Record<HeldWriteProblem | 'query', string>> = {
  host: '操作するサイトの外への送信なので、承認されても送れない',
  file: 'ファイルの付いた送信なので、承認されても送れない',
  unreadable: 'アプリが中身を読めない形の送信なので、承認されても送れない',
  'repeated-method': 'アプリが中身を読めない形の送信なので、承認されても送れない',
  query: 'アドレスに ? の付いた送信なので、承認されても送れない',
}

/** A part long enough to be a key is said as `{x}`, which a plan's path may say too: the operator learns where, never the key. */
const withoutKeys = (path: string) => path.split('/').map(s => (s.length > 40 || (s.length >= 20 && /[0-9]/.test(s) && /[a-z]/i.test(s)) ? '{x}' : s)).join('/')

export function createStoppedSends() {
  const list: StoppedSend[] = []
  return {
    add(read: { ok: true; shape: HeldWriteShape } | { ok: false; problem: HeldWriteProblem }, held: { method: string; url: string }, afterAction: number): void {
      let path: string | null = null
      try { path = read.ok ? read.shape.path : read.problem === 'host' ? null : new URL(held.url).pathname } catch { /* not an address */ }
      const never = !read.ok ? NEVER[read.problem] : read.shape.query !== null ? NEVER.query : undefined
      // The page names its method: one that is no plain write is not repeated to the operator.
      const method = browserRunWriteMethod(held.method.toUpperCase())
      if (path !== null) path = withoutKeys(path)
      const before = list.findIndex(s => s.method === method && s.path === path)
      if (before !== -1) list.splice(before, 1)
      else if (list.length >= STOPPED_SENDS_MAX) list.shift()
      list.push({ method, path, afterAction, ...(never ? { never } : {}) })
    },
    list: (): readonly StoppedSend[] => list,
  }
}

const STOPPED_SENDS_HOW = 'この画面がサイトへ送ろうとして、アプリが止めたもの（承認の前なので、1つも送られていない）。押しても画面が進まない・候補が出ないのは、このためのことがある。同じ物を押し直しても進まない。'
  + 'ここの method と path は、sendsTo と同じに plan の writes に書ける（承認されると、その送信は通る）。頼まれたことに要る送信なら、writes に入れて plan を出す。{x} は、そこが長い番号か鍵のような文字だった印で、そのまま writes に書ける。まだ見ていない送り先は推測で書かず、summary に「まだ分からない」と書く。'

/** The stopped sends as the operator's material says them, or null: none yet. */
export function stoppedSendsMaterial(list: readonly StoppedSend[]): { how: string; list: Array<{ afterAction: number; method: string; path: OutsideValue | null; never?: string }> } | null {
  if (list.length === 0) return null
  return { how: STOPPED_SENDS_HOW, list: list.map(s => ({ afterAction: s.afterAction, method: s.method, path: s.path === null ? null : outsideValue(s.path), ...(s.never ? { never: s.never } : {}) })) }
}

/** How often one work may ask for a send the plan did not name. */
export const ASK_SEND_MAX = 5
const ASK_SEND_HOW = '計画になかった送信のうち、本人に聞けば送れるもの（writes の number）。頼まれたことに要る送信なら {"do":"ask_send","write":<number>} と答え、次に、同じボタンをもう一度押す。すると本人のカードに中身が全部出て、本人が押した時だけ1回送られる。頼まれたことに関係のない送信（記録・計測・下書きなど）では聞かない。'
export const askSendMaterial = (writes: readonly number[]): { how: string; writes: readonly number[] } | null => (writes.length > 0 ? { how: ASK_SEND_HOW, writes } : null)
/** What the operator reads in its history of its `ask_send`. */
export const ASK_SEND_TOLD = {
  ready: '準備ができました。同じボタンをもう一度押すと、本人のカードに中身が出ます',
  no: 'この送信は、本人に聞いて送ることができません',
} as const

export interface WorkTried {
  phase: 'preview' | 'work'
  last: TriedAction | null
  /** The page tried to send, and the app stopped it: before the approval (`preview`), or for this fixed reason. */
  stopped?: string | true
}

const OUTCOME = { ok: 'できました', failed: 'できたか分かりませんでした', stopped: '途中で止まりました', refused: 'できませんでした' } as const

export function workTriedWords(t: WorkTried): string {
  const name = t.last === null ? null : t.last.do === 'attach' ? 'ファイルを付けた' : t.last.do === 'ask_send' ? '計画になかった送信を本人に聞く準備' : BROWSER_TRAIL_WORDS.action[t.last.do]
  const last = t.last === null ? 'まだ何も操作していません。'
    : `最後の操作は「${name}」で、${OUTCOME[t.last.outcome]}${t.last.why ? `（${BROWSER_REFUSAL_WORDS[t.last.why]}）` : ''}。`
  const stopped = t.stopped === undefined ? ''
    : t.stopped === true ? '画面がサイトへ送ろうとした物を、承認の前なのでアプリが止めています。画面が進まないのは、そのためかもしれません。'
      : `画面がサイトへ送ろうとした物を、アプリが止めました：${t.stopped}。`
  return `止まった所：${t.phase === 'preview' ? '計画を作る前の下見' : '承認のあとの作業'}。${last}${stopped}`
}
