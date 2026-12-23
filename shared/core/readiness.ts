/**
 * 「準備の1枚」's answer, one shape for every kind of work that needs things in place before it can run (a browser write
 * on a site, a step started by a time, …): ready, or **the one next thing to do** — the first of the kind's conditions
 * (in its fixed order) still missing, who does it and the words for the person reading it. Never a list to work through:
 * once that one is done, asking again names the next (UX checks 12-23: 「次にすることを1つだけ」).
 *
 * Pure and generic: it names no kind of work. Each kind keeps its conditions, their order and their words in its own file
 * (`browser-readiness.ts`, …); the server judges them (it is the authority on settings, grants and approvals).
 */

/**
 * Who can do the next thing: `you` (the person asking, on their own screen), `admin` (an owner or an admin of the
 * company), `maker` (whoever wrote the procedure or the plugin: the FDE, a skill editor), `person` (one named member
 * other than the person asking — the words name them, e.g. the responsible person who must accept a scheduled job).
 */
export type ReadinessWho = 'you' | 'admin' | 'maker' | 'person'

export interface ReadinessNext<C extends string = string> {
  /** The missing condition (a fixed code of the kind: never shown to a person). */
  condition: C
  who: ReadinessWho
  /** Plain Japanese for the person reading it: what is missing and who does what about it, one or two sentences. */
  words: string
  /**
   * Whether the person asking may do it now, by the server's own rules (an owner / admin reading `who: 'admin'`, the
   * responsible person resuming their own pause, …): the screens offer the press only then and never interpret `who`.
   * Absent: not said (a kind that answers only `you` / others).
   */
  canAct?: boolean
}

export type Readiness<C extends string = string> =
  | { ready: true; checkedAt: string }
  | { ready: false; next: ReadinessNext<C>; checkedAt: string }

/**
 * The answer from the kind's conditions in order: the first one `missing` says is missing, with its `who` and `words`;
 * ready when none is. `checkedAt`: when the facts were read (ISO 8601).
 */
export function readinessOf<C extends string>(
  order: readonly C[],
  missing: (condition: C) => boolean,
  words: Readonly<Record<C, { who: ReadinessWho; words: string; canAct?: boolean }>>,
  checkedAt: string,
): Readiness<C> {
  const first = order.find(missing)
  return first === undefined ? { ready: true, checkedAt } : { ready: false, next: { condition: first, ...words[first] }, checkedAt }
}
