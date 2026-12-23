// これを外すと起きる事故：（試験用の見本）確かめていない行を、確かめた行として渡せてしまう（#0）
// A fixture for guardrails-checks.mjs: the gate file of the fixture type `CheckedFixture`.
declare const checked: unique symbol
export type CheckedFixture<T> = T & { readonly [checked]: true }

export interface GuardrailFixtureRow { id: string; owner: string }

/** The one check: here a cast is how the type is made. */
export function checkRow(row: GuardrailFixtureRow, reader: string): CheckedFixture<GuardrailFixtureRow> | null {
  return row.owner === reader ? (row as CheckedFixture<GuardrailFixtureRow>) : null
}

export function show(row: CheckedFixture<GuardrailFixtureRow>): string {
  return row.id
}

/** Fixture types for the switch rule: what a send came to, and a row's state, made only here. */
export type CheckedSendOutcome = { kind: 'sent' } | { kind: 'not-sent' } | { kind: 'unknown' }
export type CheckedState = 'open' | 'closed' | undefined
