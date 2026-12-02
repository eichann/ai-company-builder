/**
 * Rules about a core action that the type format cannot say because they read the record's history (records.md "The state
 * engine"): checked by the engine after who may act — on every call, by hand or by the AI — and in `whoMay`, so no screen
 * shows a button that would be refused. Null = allowed; else the refusal (409). Pure (imports only sibling core modules:
 * server/tests/unit/core-purity.test.ts); core rules only.
 *
 * - `interaction.reopen_for_reply` 「返事が要る」 (interaction 10): only a message 「AI が済ませたもの」 lists as `no_reply` — the
 *   AI's own judgement into 対応済み, not at the member's request, with nothing made from it and no reply of ours in the
 *   thread (`aiDoneOf`, the one rule the list uses; its 7-day window is the list's only). The member's own closes keep
 *   their own way back (the entry's ［元に戻す］); a `task` / `reply` judgement's work is where that goes on.
 * - `interaction.set_aside`: never over a person's put-back (`PERSON_DECIDED`), also through the generic action.
 */
import { NOT_FROM_HERE, PERSON_DECIDED, personPutBack, REOPEN_FOR_REPLY_ACTION } from './core-types'
import { aiDoneOf, madeWorkFrom } from './decide-list'
import type { ActorKind } from './record-ledger'

/** What a history rule may read of the record; the costly parts are asked only when a rule needs them. */
export interface ActionHistoryFacts {
  /** The record's state now. */
  state: string | null
  /** Its server fields now. */
  fields: Readonly<Record<string, unknown>>
  /** Its ledger, oldest → newest. */
  ledger: ReadonlyArray<{ version: number; action: string; fromState: string | null; toState: string | null; actorId: string; actorKind: ActorKind; askedBy?: string | null; at: string }>
  /** The live records linking to it that the acting member reads, through a link they may follow: type and link name. */
  linkedFrom: () => ReadonlyArray<{ type: string; name: string }>
  /** Any reply of ours in the record's thread (a message the company sent). */
  ourReplyInThread: () => boolean
}

export type ActionHistoryRefusal = { error: string; code: string }
type Rule = (facts: ActionHistoryFacts) => ActionHistoryRefusal | null

const RULES: Readonly<Record<string, Readonly<Record<string, Rule>>>> = {
  interaction: {
    [REOPEN_FOR_REPLY_ACTION]: f => {
      const me = typeof f.fields.assignee === 'string' ? f.fields.assignee : ''
      const done = aiDoneOf({
        state: f.state, intakeReason: null, entries: f.ledger.map(e => ({ ...e, askedBy: e.askedBy ?? null })), me,
        madeWork: madeWorkFrom(f.linkedFrom()), repliedInThread: f.ourReplyInThread,
      })
      return done?.why === 'no_reply' ? null : NOT_FROM_HERE
    },
    set_aside: f => (personPutBack(f.ledger) ? PERSON_DECIDED : null),
  },
}

/** The history rule of `type`'s `action`, if the core has one. */
export function actionHistoryRule(type: string, action: string): Rule | undefined {
  const rules = Object.prototype.hasOwnProperty.call(RULES, type) ? RULES[type] : undefined
  return rules && Object.prototype.hasOwnProperty.call(rules, action) ? rules[action] : undefined
}
