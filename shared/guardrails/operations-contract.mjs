#!/usr/bin/env node
// The released contract of the business operations (shared/types/operations-contract.json: each operation's name,
// kind, entrances, input, answer and refusal codes, written from the operations list — server/tests/helpers/
// operations-contract.ts) only grows in ways the apps and plugins already released can read. Against the base
// commit's copy, CI fails when an operation is gone, its kind or answer changed, an entrance dropped, a refusal code
// dropped, a field of its answer is gone, may now be absent or is another kind of value, or its input lost a key, changed a key's type, became required, or now refuses keys it accepted. What JSON
// Schema cannot show (a zod `refine`) is not compared: such a check stays out of an operation's input.
// (The copy matching the operations list is server/tests/unit/operations-contract.test.ts.)
//
//   node shared/guardrails/operations-contract.mjs --base <ref>
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const CONTRACT_PATH = 'shared/types/operations-contract.json'

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** The kinds a value may be (one, or an `anyOf`'s). */
const kinds = shape => shape.anyOf ?? [shape]
const nested = shape => shape.type === 'object' || shape.type === 'array'
const fewest = lists => lists.reduce((a, b) => (b.length < a.length ? b : a))

/**
 * What of an answer (`was`, the released one) a released reader would no longer find in `is`, one line each. New
 * fields are fine; a kind no longer answered is too, unless it held fields.
 */
function answerBreaks(was, is, at) {
  const here = at || '(the whole)'
  if (Object.keys(was).length === 0) return []
  if (Object.keys(is).length === 0) return [`${here} may now be anything`]
  const like = (list, k) => list.filter(o => o.type === k.type && o.again === k.again)
  const breaks = []
  for (const k of kinds(is)) {
    const old = like(kinds(was), k)
    breaks.push(...(old.length === 0 ? [`${here} may now be ${k.type ?? k.again}`] : fewest(old.map(o => kindBreaks(o, k, at)))))
  }
  for (const o of kinds(was).filter(nested)) {
    const now = like(kinds(is), o)
    breaks.push(...(now.length === 0 ? [`${here} is no longer ${o.type}`] : fewest(now.map(k => kindBreaks(o, k, at)))))
  }
  return [...new Set(breaks)]
}

function kindBreaks(was, is, at) {
  if (was.only !== undefined && is.only !== was.only) return [`${at} may now be ${!was.only}`]
  if (was.type === 'array') return answerBreaks(was.items, is.items, `${at}[]`)
  if (was.type !== 'object') return []
  const breaks = []
  for (const [k, shape] of Object.entries(was.properties ?? {})) {
    const path = at ? `${at}.${k}` : k
    if (!(k in (is.properties ?? {}))) { breaks.push(`${path} removed`); continue }
    if ((was.required ?? []).includes(k) && !(is.required ?? []).includes(k)) breaks.push(`${path} may now be absent`)
    breaks.push(...answerBreaks(shape, is.properties[k], path))
  }
  if (was.additionalProperties) breaks.push(...answerBreaks(was.additionalProperties, is.additionalProperties ?? {}, `${at}{}`))
  return breaks
}

/** What `now` breaks of `base` (both parsed contracts), one line each; empty = released readers are safe. */
export function contractBreaks(base, now) {
  const breaks = []
  const byName = new Map(now.operations.map(o => [o.name, o]))
  for (const was of base.operations) {
    const is = byName.get(was.name)
    if (!is) { breaks.push(`${was.name}: removed`); continue }
    if (is.kind !== was.kind) breaks.push(`${was.name}: kind ${was.kind} → ${is.kind}`)
    for (const s of was.surfaces) if (!is.surfaces.includes(s)) breaks.push(`${was.name}: entrance ${s} dropped`)
    if (!same(is.output, was.output)) breaks.push(`${was.name}: answer changed`)
    // (A base from before the contract held the fields has none to compare.)
    if (was.answer) breaks.push(...(is.answer ? answerBreaks(was.answer, is.answer, '') : ['its fields are not listed']).map(b => `${was.name}: answer ${b}`))
    for (const r of was.refusals) if (!is.refusals.includes(r)) breaks.push(`${was.name}: refusal ${r} dropped`)
    const wi = was.input, ii = is.input
    for (const [k, schema] of Object.entries(wi.properties ?? {})) {
      // A key gone is a break even when unknown keys are ignored: what a released caller sends would silently stop counting.
      if (!(k in (ii.properties ?? {}))) { breaks.push(`${was.name}: input ${k} removed`); continue }
      if (!same(ii.properties[k], schema)) breaks.push(`${was.name}: input ${k} changed`)
    }
    for (const k of ii.required ?? []) if (!(wi.required ?? []).includes(k)) breaks.push(`${was.name}: input ${k} now required`)
    if (wi.additionalProperties !== false && ii.additionalProperties === false) breaks.push(`${was.name}: input now refuses other keys`)
  }
  return breaks
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2)
  const base = argv.includes('--base') ? argv[argv.indexOf('--base') + 1] : undefined
  if (!base) { console.error('usage: node shared/guardrails/operations-contract.mjs --base <ref>'); process.exit(2) }
  const now = JSON.parse(fs.readFileSync(path.join(ROOT, CONTRACT_PATH), 'utf8'))
  try {
    execFileSync('git', ['cat-file', '-e', `${base}^{commit}`], { cwd: ROOT, stdio: 'ignore' })
  } catch {
    console.error(`::error::operations contract: the base ${base} is not a commit here (fetch it): nothing was compared`)
    process.exit(1)
  }
  let baseText
  try {
    baseText = execFileSync('git', ['show', `${base}:${CONTRACT_PATH}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch { /* the base has no contract yet */ }
  if (baseText === undefined) { console.log('operations contract: the base has none yet'); process.exit(0) }
  const breaks = contractBreaks(JSON.parse(baseText), now)
  for (const b of breaks) console.error(`::error file=${CONTRACT_PATH}::operations contract: ${b} — released apps read it. Keep it; add only what they can ignore.`)
  if (breaks.length) process.exit(1)
  console.log(`operations contract: compatible with the base (${now.operations.length} operations)`)
}
