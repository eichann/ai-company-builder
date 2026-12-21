#!/usr/bin/env node
// The released run-event contract (shared/types/run-events-contract.json, written from shared/core/run-events.ts) only
// grows: the kit's demos, plugin screens and the run engine are written against it. Against the base commit's copy, CI
// fails when a kind is gone; its version (`since`), writer, audience, wait or end changed; a field is gone, retyped,
// re-enumerated, re-limited or newly required; a new kind does not take a version above every released one; the
// version went down; or an op is gone. Adding an optional field, a kind under a raised version, or an op is fine.
// (The copy matching the code is plugin-kit/tests/run-events-contract.test.ts.)
//
//   node shared/guardrails/run-events-contract.mjs --base <ref>
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const RUN_EVENTS_CONTRACT_PATH = 'shared/types/run-events-contract.json'

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const KIND_KEYS = ['since', 'writer', 'toScreen', 'opens', 'closes', 'ends', 'sideConsult']

/** A field's released spec against its spec now (`where` names it), one line per break. */
function fieldBreaks(was, is, where, out) {
  if (is === undefined) { out.push(`${where}: removed`); return }
  if (is.type !== was.type) { out.push(`${where}: type ${was.type} → ${is.type}`); return }
  if (!was.required && is.required) out.push(`${where}: now required`)
  if (was.required && !is.required) out.push(`${where}: no longer always there`)
  for (const k of ['max', 'pattern', 'enum', 'maxChars']) if (!same(was[k], is[k])) out.push(`${where}: ${k} changed`)
  if (was.type === 'object') {
    for (const [name, spec] of Object.entries(was.fields)) fieldBreaks(spec, is.fields[name], `${where}.${name}`, out)
    for (const [name, spec] of Object.entries(is.fields)) if (!(name in was.fields) && spec.required) out.push(`${where}.${name}: added as required`)
  }
  if (was.type === 'list') fieldBreaks(was.items, is.items, `${where}[]`, out)
}

/** What `now` breaks of `base` (both parsed copies), one line each; empty = what was written against it still reads. */
export function runEventsBreaks(base, now) {
  const out = []
  if (now.version < base.version) out.push(`version ${base.version} → ${now.version}`)
  const released = Math.max(0, ...Object.values(base.kinds).map(k => k.since))
  for (const [kind, was] of Object.entries(base.kinds)) {
    const is = now.kinds[kind]
    if (!is) { out.push(`${kind}: removed`); continue }
    for (const k of KIND_KEYS) if (!same(was[k], is[k])) out.push(`${kind}: ${k} changed`)
    for (const [name, spec] of Object.entries(was.fields)) fieldBreaks(spec, is.fields[name], `${kind}.${name}`, out)
    for (const [name, spec] of Object.entries(is.fields)) if (!(name in was.fields) && spec.required) out.push(`${kind}.${name}: added as required`)
  }
  for (const [kind, is] of Object.entries(now.kinds)) {
    if (kind in base.kinds) continue
    if (!(is.since > released)) out.push(`${kind}: a new kind takes a version above ${released} (readers of ${released} would meet it unannounced)`)
  }
  const top = Math.max(0, ...Object.values(now.kinds).map(k => k.since))
  if (now.version !== top) out.push(`version ${now.version} is not the newest kind's (${top})`)
  for (const op of Object.keys(base.ops)) if (!(op in now.ops)) out.push(`op ${op}: removed`)
  return out
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2)
  const base = argv.includes('--base') ? argv[argv.indexOf('--base') + 1] : undefined
  if (!base) { console.error('usage: node shared/guardrails/run-events-contract.mjs --base <ref>'); process.exit(2) }
  const now = JSON.parse(fs.readFileSync(path.join(ROOT, RUN_EVENTS_CONTRACT_PATH), 'utf8'))
  try {
    execFileSync('git', ['cat-file', '-e', `${base}^{commit}`], { cwd: ROOT, stdio: 'ignore' })
  } catch {
    console.error(`::error::run-event contract: the base ${base} is not a commit here (fetch it): nothing was compared`)
    process.exit(1)
  }
  let baseText
  try {
    baseText = execFileSync('git', ['show', `${base}:${RUN_EVENTS_CONTRACT_PATH}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch { /* the base has no copy yet */ }
  if (baseText === undefined) { console.log('run-event contract: the base has none yet'); process.exit(0) }
  const breaks = runEventsBreaks(JSON.parse(baseText), now)
  for (const b of breaks) console.error(`::error file=${RUN_EVENTS_CONTRACT_PATH}::run-event contract: ${b} — demos, screens and the run engine read it. Keep it; add only what they can ignore.`)
  if (breaks.length) process.exit(1)
  console.log(`run-event contract: compatible with the base (version ${now.version}, ${Object.keys(now.kinds).length} kinds)`)
}
