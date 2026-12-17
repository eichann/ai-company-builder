// A fixture for guardrails.test.mjs: every line marked CHEAT must be reported, every line marked OK must not.
import { checkRow, show, type CheckedFixture, type CheckedFixture as Renamed, type Row } from './gate'

declare const row: Row
declare const text: string
declare const maybe: CheckedFixture<Row> | undefined

export function cheats(): unknown[] {
  return [
    show(row as CheckedFixture<Row>), // CHEAT as
    show(<CheckedFixture<Row>>row), // CHEAT angle
    show(row as unknown as CheckedFixture<Row>), // CHEAT as-unknown-as
    show(row as any), // CHEAT as-any
    show(JSON.parse(text)), // CHEAT any-argument
    show(maybe!), // CHEAT non-null
  ]
}

type Local = CheckedFixture<Row>
type Nested = Local

export function cheatDeclared(): string {
  const parsed: CheckedFixture<Row> = JSON.parse(text) // CHEAT any-declared
  return parsed.id
}

export function cheatsAround(): unknown[] {
  const parse = (s: string): CheckedFixture<Row> => JSON.parse(s) // CHEAT arrow-body
  const list: CheckedFixture<Row>[] = [JSON.parse(text)] // CHEAT array-element
  return [
    parse, list,
    show(row as Local), // CHEAT local-alias
    show(row as Nested), // CHEAT alias-of-alias
    show(row as Renamed<Row>), // CHEAT renamed-import
    show(row as Parameters<typeof show>[0]), // CHEAT computed-type
    show(row as unknown as Local), // CHEAT as-unknown-as-alias
  ]
}

export function fine(): unknown[] {
  const checked = checkRow(row, 'me')
  return [
    checked ? show(checked) : null, // OK from the gate
    maybe ? show(maybe) : null, // OK narrowed
    row as Row, // OK not a guarded type
    JSON.parse(text) as Row, // OK not a guarded type
  ]
}
