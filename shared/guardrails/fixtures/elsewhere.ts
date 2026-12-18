// A fixture for guardrails-checks.mjs: every line marked CHEAT must be reported, every line marked OK must not.
import { checkRow, show, type CheckedFixture, type CheckedFixture as Renamed, type GuardrailFixtureRow } from './gate'

declare const row: GuardrailFixtureRow
declare const text: string
declare const maybe: CheckedFixture<GuardrailFixtureRow> | undefined

export function cheats(): unknown[] {
  return [
    show(row as CheckedFixture<GuardrailFixtureRow>), // CHEAT as
    show(<CheckedFixture<GuardrailFixtureRow>>row), // CHEAT angle
    show(row as unknown as CheckedFixture<GuardrailFixtureRow>), // CHEAT as-unknown-as
    show(row as any), // CHEAT as-any
    show(JSON.parse(text)), // CHEAT any-argument
    show(maybe!), // CHEAT non-null
  ]
}

type Local = CheckedFixture<GuardrailFixtureRow>
type Nested = Local

export function cheatDeclared(): string {
  const parsed: CheckedFixture<GuardrailFixtureRow> = JSON.parse(text) // CHEAT any-declared
  return parsed.id
}

export function cheatsAround(): unknown[] {
  const parse = (s: string): CheckedFixture<GuardrailFixtureRow> => JSON.parse(s) // CHEAT arrow-body
  const list: CheckedFixture<GuardrailFixtureRow>[] = [JSON.parse(text)] // CHEAT array-element
  return [
    parse, list,
    show(row as Local), // CHEAT local-alias
    show(row as Nested), // CHEAT alias-of-alias
    show(row as Renamed<GuardrailFixtureRow>), // CHEAT renamed-import
    show(row as Parameters<typeof show>[0]), // CHEAT computed-type
    show(row as unknown as Local), // CHEAT as-unknown-as-alias
  ]
}

export function fine(): unknown[] {
  const checked = checkRow(row, 'me')
  return [
    checked ? show(checked) : null, // OK from the gate
    maybe ? show(maybe) : null, // OK narrowed
    row as GuardrailFixtureRow, // OK not a guarded type
    JSON.parse(text) as GuardrailFixtureRow, // OK not a guarded type
  ]
}
