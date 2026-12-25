// これを外すと起きる事故：決まった承認のお願いが表にない状態へ動き、断られたお願いの頼み直しが止まる（#1333）
/**
 * The state machine of an approval request (承認のお願い): its closed set of states, what a person (or the server
 * after the approved operation) does to it, and the one transition function. Before, the approvals service compared
 * the state with string literals at each route (`a.state !== 'pending'`) and named the next state itself
 * (`to: 'approved'`), and the record engine checked the move against a separate list (core-types.ts); a typo compiled
 * and the two lists could drift. Now:
 *
 * - `ApprovalState` is the six words; text becomes one only through `parseApprovalState` (a cast elsewhere is a lint
 *   error, shared/guardrails/gates/approval-machine.mjs), and a switch over one names every state.
 * - `approvalNext(from, action)` is the one table (from-state × action → to-state, or refused): the service asks it
 *   before every write and writes the state it answers; the record engine's list for approvals is made from it
 *   (`approvalTransitions`, core-types.ts); the database refuses any other state or move of an approval record
 *   (`approvalStateSql`, triggers in db/schema/records.ts). A test compares the database's answers with this table.
 *
 * Who may do an action (the approver, the requester) is the service's rule, not this table's.
 */

export const APPROVAL_STATES = ['pending', 'approved', 'sent_back', 'stale', 'withdrawn', 'failed'] as const
export type ApprovalState = typeof APPROVAL_STATES[number]

/**
 * Where every request starts (承認待ち): the core's approval type says it (`initial`, core-types.ts), and the service
 * writer creates there whatever a company's own definition says (`serviceMachineInitial`, `serviceMachineProblems`).
 */
export const APPROVAL_INITIAL: ApprovalState = 'pending'

/** What happens to a request (the record ledger's action names). */
export const APPROVAL_ACTIONS = ['approve', 'send_back', 'mark_stale', 'withdraw', 'same_as_existing', 'mark_failed'] as const
export type ApprovalAction = typeof APPROVAL_ACTIONS[number]

/** A request's state from stored text, or null for any other word. */
export function parseApprovalState(v: unknown): ApprovalState | null {
  return typeof v === 'string' && (APPROVAL_STATES as readonly string[]).includes(v) ? (v as ApprovalState) : null
}

/** Why a request does not move: it is decided already (or not in a state this action starts from). */
export type ApprovalRefusal = 'decided'
export type ApprovalNext = { ok: true; to: ApprovalState } | { ok: false; refused: ApprovalRefusal }

const to = (state: ApprovalState): ApprovalNext => ({ ok: true, to: state })
const decided: ApprovalNext = { ok: false, refused: 'decided' }

/**
 * The one transition of a request.
 * - Only a pending request is approved, sent back or marked stale (its content changed).
 * - Withdrawn (by the requester, or 「同じもの」): pending, or sent back (the requester's turn again).
 * - Failed: the approved operation did not go through — decided at once (pending) or after it was approved; the
 *   approval stays used (one use only).
 * - approved, stale, withdrawn and failed are final.
 */
export function approvalNext(from: ApprovalState, action: ApprovalAction): ApprovalNext {
  switch (from) {
    case 'pending':
      switch (action) {
        case 'approve': return to('approved')
        case 'send_back': return to('sent_back')
        case 'mark_stale': return to('stale')
        case 'withdraw':
        case 'same_as_existing': return to('withdrawn')
        case 'mark_failed': return to('failed')
      }
      return unreachable(action)
    case 'sent_back':
      switch (action) {
        case 'withdraw':
        case 'same_as_existing': return to('withdrawn')
        case 'approve':
        case 'send_back':
        case 'mark_stale':
        case 'mark_failed': return decided
      }
      return unreachable(action)
    case 'approved':
      switch (action) {
        case 'mark_failed': return to('failed')
        case 'approve':
        case 'send_back':
        case 'mark_stale':
        case 'withdraw':
        case 'same_as_existing': return decided
      }
      return unreachable(action)
    case 'stale':
    case 'withdrawn':
    case 'failed':
      return decided
  }
  return unreachable(from)
}

/** After a switch that names every member: TS fails here when a state or an action is added and not placed. */
function unreachable(x: never): never {
  throw new Error(`approval: not a state or action this machine knows: ${String(x)}`)
}

/** Who may take a request back (`withdraw`), by hand or by asking anew in its place (「直す」): the one who asked, nobody else. */
export function mayWithdraw(userId: string, requestedBy: unknown): boolean {
  return userId !== '' && userId === requestedBy
}

/** Every move the table allows, as the record engine's list (`{ from, to }`, from-states grouped by to-state). */
export function approvalTransitions(): Array<{ from: ApprovalState[]; to: ApprovalState }> {
  const byTo = new Map<ApprovalState, ApprovalState[]>()
  for (const from of APPROVAL_STATES) {
    for (const action of APPROVAL_ACTIONS) {
      const next = approvalNext(from, action)
      if (!next.ok) continue
      const froms = byTo.get(next.to) ?? []
      if (!froms.includes(from)) froms.push(from)
      byTo.set(next.to, froms)
    }
  }
  return [...byTo].map(([to, from]) => ({ from, to }))
}

/**
 * The same table as SQL over a change of an approval's state (`OLD` / `NEW` in a trigger): true when it is allowed —
 * the same state (a change of fields only), a move the table has, or a change that involves a state outside the six
 * (a company's own type file may add one: not this table's to judge, and the service never writes one).
 */
export function approvalMoveSql(oldState: string, newState: string): string {
  const q = (s: string) => `'${s}'`
  const six = `(${APPROVAL_STATES.map(q).join(', ')})`
  const pairs = approvalTransitions().flatMap(t => t.from.map(f => `(${oldState} = ${q(f)} AND ${newState} = ${q(t.to)})`))
  return `COALESCE(${oldState} IS ${newState} OR ${oldState} IS NULL OR ${newState} IS NULL OR ${oldState} NOT IN ${six} OR ${newState} NOT IN ${six} OR ${pairs.join(' OR ')}, 0)`
}
