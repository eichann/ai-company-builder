// これを外すと起きる事故：（試験用の見本）確かめていない行を、確かめた行として渡せてしまう（#0）
// A fixture for guardrails.test.mjs: the gate file of the fixture type `CheckedFixture`.
declare const checked: unique symbol
export type CheckedFixture<T> = T & { readonly [checked]: true }

export interface Row { id: string; owner: string }

/** The one check: here a cast is how the type is made. */
export function checkRow(row: Row, reader: string): CheckedFixture<Row> | null {
  return row.owner === reader ? (row as CheckedFixture<Row>) : null
}

export function show(row: CheckedFixture<Row>): string {
  return row.id
}
