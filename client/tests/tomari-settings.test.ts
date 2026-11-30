import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CONTEXT_COMPACTION_TOKENS, compactionTokens } from '../shared/agents/context-compaction'
import type { AgentId } from '../shared/agents/registry'
import { TOMARI_NOT_IN_EFFECT_TITLE, tomariCompactionNote, type TomariSettingsView } from '../shared/tomari-settings'
import { createTomariSettings } from '../electron/features/tomari/settings'
import type { AppConfig, ConfigStore } from '../electron/services/config-store'

// とまり's settings on this PC (piece T14): what the member chooses reaches T3's table for とまり's turns, per account,
// and the line beside it says only what the agent itself answered.

function world(initial: AppConfig = {}, agent: AgentId = 'claude-code') {
  let config: AppConfig = structuredClone(initial)
  let saved = 0
  const store: ConfigStore = {
    load: () => config,
    save: next => { config = structuredClone(next); saved++ },
    authMode: () => agent,
    serverUrl: () => '',
  }
  let user: string | null = 'u-a'
  const settings = createTomariSettings({ config: store, userId: () => user })
  return { settings, signIn: (id: string | null) => { user = id }, saved: () => saved, config: () => config }
}

test('the step chosen on the screen is what とまり\'s turn hands each agent, through T3\'s table', () => {
  const w = world()
  assert.equal(w.settings.forTurn('claude-code').length, 'normal')
  assert.ok(w.settings.change({ compaction: 'long' }))
  const length = w.settings.forTurn('claude-code').length
  assert.equal(length, 'long')
  assert.equal(compactionTokens('claude-code', length, 1_000_000), CONTEXT_COMPACTION_TOKENS.long)
  assert.equal(compactionTokens('codex', length, 1_000_000), CONTEXT_COMPACTION_TOKENS.long)
  // Only the step's name is stored, never tokens (the numbers may change with the trial).
  assert.deepEqual(w.config().tomariSettings, { 'u-a': { enabled: true, compaction: 'long', callKey: null } })
})

test('per person: another member signed in on this PC has their own, and nobody signed in reads and writes nothing', () => {
  const w = world()
  w.settings.change({ compaction: 'short' })
  w.signIn('u-b')
  assert.equal(w.settings.forTurn('claude-code').length, 'normal')
  w.settings.change({ compaction: 'longest' })
  w.signIn('u-a')
  assert.equal(w.settings.forTurn('claude-code').length, 'short')
  w.signIn(null)
  const before = w.saved()
  assert.equal(w.settings.view(), null)
  assert.equal(w.settings.change({ compaction: 'long' }), null)
  assert.equal(w.saved(), before)
})

test('a change that is not a step or a key is refused and nothing is stored', () => {
  const w = world()
  for (const bad of [{ compaction: '999999' }, { enabled: 'no' }, { enabled: false, compaction: '999999' }, { compaction: 'short', callKey: { code: 'KeyK', meta: false, ctrl: false, alt: false, shift: false } }, {}, null, 'short']) {
    assert.equal(w.settings.change(bad), null, JSON.stringify(bad))
  }
  assert.equal(w.saved(), 0)
  const key = { code: 'Space', meta: true, ctrl: false, alt: false, shift: true }
  assert.deepEqual(w.settings.change({ callKey: key })?.settings.callKey, key)
  assert.equal(w.settings.change({ callKey: null })?.settings.callKey, null)
})

test('what an older or hand-edited config.json holds reads as the default, never as tokens', () => {
  const w = world({ tomariSettings: { 'u-a': { compaction: 120000, callKey: { code: 'Escape', meta: true } } } })
  assert.equal(w.settings.forTurn('claude-code').length, 'normal')
  assert.equal(w.settings.view()?.settings.callKey, null)
  // A user id like a prototype key is just another account.
  w.signIn('__proto__')
  assert.equal(w.settings.forTurn('claude-code').length, 'normal')
})

const view = (over: Partial<TomariSettingsView>): TomariSettingsView => ({ settings: { enabled: true, compaction: 'normal', callKey: null }, agentId: 'claude-code', heard: null, ...over })

test('the line says 「効いていません」 when the agent answered that something else decides', () => {
  const w = world()
  w.settings.forTurn('claude-code').onSetting!({ state: 'not-in-effect', requestedTokens: 250_000, cause: 'turned-off' })
  const note = tomariCompactionNote(w.settings.view()!)
  assert.equal(note.kind, 'not-in-effect')
  assert.ok('title' in note && note.title === TOMARI_NOT_IN_EFFECT_TITLE)
  assert.match(note.text, /切られています/)
  // Still true after the member picks another step: the cause is this PC's setting, not the step.
  w.settings.change({ compaction: 'long' })
  assert.equal(tomariCompactionNote(w.settings.view()!).kind, 'not-in-effect')
})

test('a late answer stays with the account and the step of its turn', () => {
  const w = world()
  const turn = w.settings.forTurn('claude-code')
  // The member picks another step before the agent answers about the turn that ran with ふつう.
  w.settings.change({ compaction: 'long' })
  turn.onSetting!({ state: 'in-effect', requestedTokens: 250_000, windowTokens: 250_000 })
  assert.equal(w.settings.view()!.heard!.length, 'normal')
  assert.notEqual(tomariCompactionNote(w.settings.view()!).kind, 'in-effect')
  // Another member signs in before an answer of the first member's turn arrives.
  const first = w.settings.forTurn('claude-code')
  w.signIn('u-b')
  first.onSetting!({ state: 'not-in-effect', requestedTokens: 250_000, cause: 'turned-off' })
  assert.equal(w.settings.view()!.heard, null)
  w.signIn('u-a')
  assert.equal(tomariCompactionNote(w.settings.view()!).kind, 'not-in-effect')
})

test('a key the computer takes (⌘Q) is refused by main too, whatever the screen sent', () => {
  const w = world()
  assert.equal(w.settings.change({ callKey: { code: 'KeyQ', meta: true, ctrl: false, alt: false, shift: false } }), null)
  assert.equal(w.saved(), 0)
})

test('「効いています」 only for the step chosen now, and only from the agent in use now', () => {
  const inEffect = { agentId: 'claude-code' as const, length: 'normal' as const, report: { state: 'in-effect' as const, requestedTokens: 250_000, windowTokens: 250_000 } }
  assert.equal(tomariCompactionNote(view({ heard: inEffect })).kind, 'in-effect')
  assert.equal(tomariCompactionNote(view({ heard: inEffect, settings: { enabled: true, compaction: 'long', callKey: null } })).kind, 'quiet')
  // An answer about another agent says nothing about this one.
  const off = { agentId: 'claude-code' as const, length: 'normal' as const, report: { state: 'not-in-effect' as const, requestedTokens: 1, cause: 'turned-off' as const } }
  assert.equal(tomariCompactionNote(view({ agentId: 'codex', heard: off })).kind, 'cannot-confirm')
  assert.equal(tomariCompactionNote(view({})).kind, 'quiet')
})

test('an agent that cannot say whether the value holds shows 「確かめられません」 before any turn', () => {
  assert.equal(tomariCompactionNote(view({ agentId: 'codex' })).kind, 'cannot-confirm')
  const noAnswer = { agentId: 'claude-code' as const, length: 'normal' as const, report: { state: 'unknown' as const, requestedTokens: 250_000, cause: 'no-answer' as const } }
  assert.equal(tomariCompactionNote(view({ heard: noAnswer })).kind, 'cannot-confirm')
})

test('an agent without the capability says the setting is not used', () => {
  assert.equal(tomariCompactionNote(view({ agentId: 'api-key' })).kind, 'not-used')
})

test('「とまりを使う」 is on by default and off only when the member turned it off, per account', () => {
  // An older app's file (no field), or anything but exactly false, reads as on.
  const w = world({ tomariSettings: { 'u-a': { compaction: 'short' }, 'u-b': { enabled: 'no' } } } as AppConfig)
  assert.equal(w.settings.enabled(), true)
  assert.equal(w.settings.change({ enabled: false })?.settings.enabled, false)
  assert.equal(w.settings.enabled(), false)
  assert.equal(w.settings.forTurn('claude-code').length, 'short', 'the other settings stay')
  w.signIn('u-b')
  assert.equal(w.settings.enabled(), true, 'another member on this PC has their own')
  w.signIn(null)
  assert.equal(w.settings.enabled(), false, 'nobody signed in: off')
  w.signIn('u-a')
  assert.equal(w.settings.change({ enabled: true })?.settings.enabled, true)
  assert.equal(w.settings.enabled(), true)
})
