import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CONTEXT_COMPACTION_LENGTHS, CONTEXT_COMPACTION_TOKENS, claudeCompactionReport, compactionTokens } from '../shared/agents/context-compaction'

// 「とまりが覚え直すまでの長さ」 (とまり design §4-4, T3). The bounds were measured on the CLIs (chat-and-agents.md
// "How long とまり remembers").

test('a longer step never compacts earlier, for either agent and any window', () => {
  for (const window of [undefined, 200_000, 258_400, 1_000_000]) {
    for (const agent of ['claude-code', 'codex'] as const) {
      const values = CONTEXT_COMPACTION_LENGTHS.map(length => compactionTokens(agent, length, window)!)
      for (let i = 1; i < values.length; i++) assert.ok(values[i] >= values[i - 1], `${agent} ${window}: ${values}`)
    }
  }
})

test('Claude Code: never below 100,000 (the CLI ignores a smaller window) and never past the model\'s window', () => {
  // Measured: autoCompactWindow 50,000 → the CLI keeps its model default, as if nothing were set.
  // (So a step tuned lower in the trial, or a small window, still reaches the CLI as 100,000.)
  assert.equal(compactionTokens('claude-code', 'short', 90_000), 100_000)
  assert.equal(compactionTokens('claude-code', 'longest', 200_000), 200_000)
  assert.equal(compactionTokens('claude-code', 'normal', 1_000_000), CONTEXT_COMPACTION_TOKENS.normal)
})

test('Codex: held at 90% of the window it reported, or of the assumed one before any report', () => {
  assert.equal(compactionTokens('codex', 'longest', 400_000), 360_000)
  assert.equal(compactionTokens('codex', 'longest'), Math.floor(258_400 * 0.9))
  assert.equal(compactionTokens('codex', 'short', 400_000), CONTEXT_COMPACTION_TOKENS.short)
})

test('an agent without the capability gets nothing', () => {
  assert.equal(compactionTokens('api-key', 'normal', 1_000_000), undefined)
})

// The answers below are the CLI's own (`getContextUsage({ detail: 'summary' })`, CLI 2.1.332, 2026-11-30).
test('the read-back: in effect only when the CLI compacts at what was asked (or held it at the model\'s window)', () => {
  assert.deepEqual(claudeCompactionReport(150_000, { rawMaxTokens: 150_000, maxTokens: 150_000, autocompactSource: 'settings', autoCompactThreshold: 117_000, isAutoCompactEnabled: true }),
    { state: 'in-effect', requestedTokens: 150_000, windowTokens: 150_000 })
  // 2,000,000 asked of a 1M model: the CLI holds it at its window, source still 'settings'.
  assert.equal(claudeCompactionReport(2_000_000, { rawMaxTokens: 1_000_000, autocompactSource: 'settings', isAutoCompactEnabled: true }).state, 'in-effect')
  // CLAUDE_CODE_AUTO_COMPACT_WINDOW=300000 beats the flag.
  assert.deepEqual(claudeCompactionReport(150_000, { rawMaxTokens: 300_000, autocompactSource: 'env', isAutoCompactEnabled: true }),
    { state: 'not-in-effect', requestedTokens: 150_000, cause: 'other-value', windowTokens: 300_000 })
  // A smaller window from somewhere else is not ours either.
  assert.equal(claudeCompactionReport(250_000, { rawMaxTokens: 200_000, autocompactSource: 'env', isAutoCompactEnabled: true }).state, 'not-in-effect')
  // DISABLE_AUTO_COMPACT=1 beats autoCompactEnabled: true in the flag settings.
  assert.deepEqual(claudeCompactionReport(150_000, { rawMaxTokens: 1_000_000, autocompactSource: 'auto', isAutoCompactEnabled: false }),
    { state: 'not-in-effect', requestedTokens: 150_000, cause: 'turned-off' })
  // An answer without the fields says nothing.
  assert.equal(claudeCompactionReport(150_000, {}).state, 'unknown')
  assert.equal(claudeCompactionReport(150_000, undefined).state, 'unknown')
})
