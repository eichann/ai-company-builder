// A fixture for guardrails-checks.mjs (the switch rule): every line marked CHEAT must be reported, every line marked OK must not.
import type { CheckedSendOutcome, CheckedState } from './gate'

type Plain = 'a' | 'b' | 'c'
declare const outcome: CheckedSendOutcome
declare const maybeOutcome: { last?: CheckedSendOutcome }
declare const state: CheckedState
declare const plain: Plain
declare const id: string

export function cheats(): number {
  switch (outcome.kind) { // CHEAT a default does not count
    case 'sent': return 1
    default: return 0
  }
}

export function cheatsToo(): number {
  switch (state) { // CHEAT undefined is a member too
    case 'open': return 1
    case 'closed': return 2
    default: return 0
  }
}

export function cheatsNested(): number {
  switch (maybeOutcome.last?.kind) { // CHEAT read through an optional chain
    case 'sent': case 'not-sent': case 'unknown': return 1
    default: return 0
  }
}

export function cheatsWithoutDefault(): number {
  switch (outcome.kind) { // CHEAT
    case 'sent': return 1
    case 'not-sent': return 2
  }
  return 0
}

export function fine(): number {
  switch (outcome.kind) { // OK every case
    case 'sent': return 1
    case 'not-sent': return 2
    case 'unknown': return 3
  }
  switch (state) { // OK every case, and a default besides
    case 'open': case 'closed': case undefined: return 1
    default: return 0
  }
}

export function ordinary(): number {
  switch (plain) { // OK not a guarded type: a default is fine
    case 'a': return 1
    default: return 0
  }
  switch (id) { // OK not a finite union
    case 'x': return 1
    default: return 0
  }
}
