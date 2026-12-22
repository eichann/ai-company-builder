#!/usr/bin/env node
// The released run-event contract (shared/types/run-events-contract.json, written from shared/core/run-events.ts) only
// grows: the kit's demos, plugin screens and the run engine are written against it. Against the base commit's copy, CI
// fails when a kind is gone; its version (`since`), writer, audience (sealed too), wait or end changed; a field of a
// kind, of the envelope or of an op's arguments or answer is gone, retyped, re-enumerated, re-limited or newly
// required; a new kind does not take a version above every released one or closes a released wait; the version went
// down; or an op is gone, moved, lost a caller or changed its refusals; a new kind ends a run. Adding an optional field, a kind under a raised version, or an op is fine.
// A new optional argument of an op is not flagged, but an older app or server refuses unknown keys (parseRunOpArgs): a
// screen may send one only once a bridge version gates it.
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
const has = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k)
const KIND_KEYS = ['since', 'writer', 'fromRunState', 'toScreen', 'sealed', 'sealedWords', 'opens', 'closes', 'ends', 'sideConsult']
const isVersion = v => Number.isSafeInteger(v) && v >= 1

/** A field's released spec against its spec now (`where` names it), one line per break. */
function fieldBreaks(was, is, where, out) {
  if (is === undefined) { out.push(`${where}: removed`); return }
  if (is.type !== was.type) { out.push(`${where}: type ${was.type} → ${is.type}`); return }
  if (!was.required && is.required) out.push(`${where}: now required`)
  if (was.required && !is.required) out.push(`${where}: no longer always there`)
  for (const k of ['max', 'min', 'pattern', 'enum', 'maxChars']) if (!same(was[k], is[k])) out.push(`${where}: ${k} changed`)
  if (was.type === 'object') fieldsBreaks(was.fields, is.fields, `${where}.`, out)
  if (was.type === 'list') fieldBreaks(was.items, is.items, `${where}[]`, out)
}

/** Every released field kept as it was; a new one only optional. */
function fieldsBreaks(was, is, prefix, out) {
  for (const name of Object.keys(was)) fieldBreaks(was[name], has(is, name) ? is[name] : undefined, `${prefix}${name}`, out)
  for (const name of Object.keys(is)) if (!has(was, name) && is[name].required) out.push(`${prefix}${name}: added as required`)
}

/** What `now` breaks of `base` (both parsed copies), one line each; empty = what was written against it still reads. */
export function runEventsBreaks(base, now) {
  const out = []
  if (!isVersion(now.version)) out.push(`version ${now.version} is not a whole number from 1`)
  if (now.version < base.version) out.push(`version ${base.version} → ${now.version}`)
  fieldsBreaks(base.envelope ?? {}, now.envelope ?? {}, 'envelope.', out)
  const released = Math.max(0, ...Object.values(base.kinds).map(k => k.since))
  for (const kind of Object.keys(base.kinds)) {
    const was = base.kinds[kind]
    const is = has(now.kinds, kind) ? now.kinds[kind] : undefined
    if (!is) { out.push(`${kind}: removed`); continue }
    for (const k of KIND_KEYS) if (!same(was[k], is[k])) out.push(`${kind}: ${k} changed`)
    fieldsBreaks(was.fields, is.fields, `${kind}.`, out)
  }
  const releasedWaits = new Set(Object.values(base.kinds).map(k => k.opens).filter(Boolean))
  for (const kind of Object.keys(now.kinds)) {
    if (has(base.kinds, kind)) continue
    const is = now.kinds[kind]
    if (!isVersion(is.since) || !(is.since > released)) out.push(`${kind}: a new kind takes a version above ${released} (readers of ${released} would meet it unannounced)`)
    // An older screen never sees the new kind, so a wait it saw open would stay open there forever.
    if (is.closes && releasedWaits.has(is.closes)) out.push(`${kind}: a new kind may not close a released wait (${is.closes}); readers of ${released} would never see it close`)
    // Nor end a run: an older screen would never see it end (and its open wait close).
    if (is.ends) out.push(`${kind}: a new kind may not end a run; readers of ${released} would never see it end`)
  }
  const top = Math.max(0, ...Object.values(now.kinds).map(k => k.since))
  if (now.version !== top) out.push(`version ${now.version} is not the newest kind's (${top})`)
  for (const op of Object.keys(base.ops)) {
    const was = base.ops[op]
    const is = has(now.ops, op) ? now.ops[op] : undefined
    if (!is) { out.push(`op ${op}: removed`); continue }
    if (is.where !== was.where) out.push(`op ${op}: where ${was.where} → ${is.where}`)
    for (const b of was.by) if (!is.by.includes(b)) out.push(`op ${op}: caller ${b} dropped`)
    if (!same(was.refusals, is.refusals)) out.push(`op ${op}: refusals changed`)
    fieldsBreaks(was.args, is.args, `op ${op} args.`, out)
    fieldsBreaks(was.answer, is.answer, `op ${op} answer.`, out)
  }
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
  // Absent at the base is the one case that compares nothing; any other failure to read it fails (it throws).
  const listed = execFileSync('git', ['ls-tree', '--name-only', base, '--', RUN_EVENTS_CONTRACT_PATH], { cwd: ROOT, encoding: 'utf8' }).trim()
  if (listed === '') { console.log('run-event contract: the base has none yet'); process.exit(0) }
  const baseText = execFileSync('git', ['show', `${base}:${RUN_EVENTS_CONTRACT_PATH}`], { cwd: ROOT, encoding: 'utf8' })
  const breaks = runEventsBreaks(JSON.parse(baseText), now)
  for (const b of breaks) console.error(`::error file=${RUN_EVENTS_CONTRACT_PATH}::run-event contract: ${b} — demos, screens and the run engine read it. Keep it; add only what they can ignore.`)
  if (breaks.length) process.exit(1)
  console.log(`run-event contract: compatible with the base (version ${now.version}, ${Object.keys(now.kinds).length} kinds)`)
}
