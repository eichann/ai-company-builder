#!/usr/bin/env node
// The map "rule → what enforces it", made from the code itself (the repository keeps no rules document:
// this is printed, not committed). CI writes it to the job summary.
//
//   node shared/guardrails/rule-map.mjs           # print the map (markdown)
//   node shared/guardrails/rule-map.mjs --check   # also fail on a gate no test touches, or an exception without its note
//                                                 # (and warn of notes whose date is within 30 days)
//   node shared/guardrails/rule-map.mjs --expiring 14   # fail when a note's date is within 14 days (exception-expiry.yml)
//
// What it reads: the gate files (gates/), their guarded types, the ratchet's kinds (unguarded-calls.mjs), the
// lint rules that guard (shared/guardrails/eslint-rule.mjs and the configs' restricted rules), the structural
// tests, and the tests named in Japanese (each names a decision).
//
// Two checks (--check):
// 1. Each gate file is reached by at least one test (an import or a path naming it). A gate no test breaks
//    without can be removed unnoticed. Best effort: it proves a test reads the file, not that one fails without it.
// 2. Each exception to a guard carries `理由: … 期限: YYYY-MM-DD 承認: <オーナー | role | 未>` on its line or the line
//    above, and the date has not passed. An exception is: an eslint-disable of a guard rule (GUARD_RULES) anywhere,
//    any eslint-disable in a gate file, the ratchet's baseline (one note in its header), a non-zero allowance
//    in the mail-read count of guardrails-checks.mjs, and each line raising the service areas' baseline
//    (server/tests/unit/service-areas-allowances.txt). 承認: 未 waits for the owner; it is still bound by its date
//    (a service-area line with 承認: 未 also fails the Lint job's `service-areas.ts --base`: it allows nothing yet).
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { GATES } from './gates.mjs'
import guardrails from './eslint-rule.mjs'
import { KINDS, BASELINE_FILE } from './unguarded-calls.mjs'
import { parseBaseline } from '../design-tokens/design-lint.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Lint rules that stand for a guard: disabling one is an exception that needs its note. */
export const GUARD_RULES = [
  '@typescript-eslint/no-floating-promises',
  '@typescript-eslint/switch-exhaustiveness-check',
  'no-restricted-globals',
  'no-restricted-imports',
  'no-restricted-properties',
  'no-restricted-syntax',
  ...Object.keys(guardrails.rules).map(r => `guardrails/${r}`),
]
const ESLINT_CONFIGS = ['server/eslint.config.mjs', 'client/eslint.config.mjs', 'admin/eslint.config.mjs']
const STRUCTURAL_TESTS = [
  'server/tests/unit/layering.test.ts',
  'client/tests/architecture-boundaries.test.ts',
  'server/tests/unit/no-service-names.test.ts',
  'client/tests/no-service-names.test.ts',
  'server/tests/security/no-exec-sync.test.ts',
]
const BASELINE_PATH = 'shared/guardrails/unguarded-calls-baseline.txt'
const MAIL_READ_ALLOWANCES = 'shared/guardrails/guardrails-checks.mjs'
const AREA_ALLOWANCES = 'server/tests/unit/service-areas-allowances.txt'

const NOTE = /理由:\s*\S.*?期限:\s*(\d{4}-\d{2}-\d{2})\s+承認:\s*\S+/u
const JAPANESE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8')
const tracked = () => execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)
const isTest = f => /\.test\.(ts|tsx|mjs|js)$/.test(f) || /(^|\/)tests\//.test(f) || f === MAIL_READ_ALLOWANCES
const isCode = f => /\.(ts|tsx|mjs|cjs|js)$/.test(f) && !/(^|\/)(node_modules|dist)\//.test(f)

/** The first sentence-like line of a file's leading comment. */
function summary(text) {
  for (const raw of text.split('\n').slice(0, 12)) {
    if (!/^\s*(\/\*|\*|\/\/)/.test(raw)) continue
    const l = raw.replace(/^\s*(\/\*\*?|\*\/|\*|\/\/)\s?/, '').trim()
    if (l) return l
  }
  return ''
}

/** A note's problem today (or null) and its date. */
const noted = (lines, today) => ({ problem: noteProblem(lines, today), until: lines.map(l => l?.match(NOTE)).find(Boolean)?.[1] })

/** Is a note good on `today` (YYYY-MM-DD)? Returns a problem or null. */
export function noteProblem(lines, today) {
  const found = lines.map(l => l?.match(NOTE)).find(Boolean)
  if (!found) return '理由: … 期限: YYYY-MM-DD 承認: … がない'
  if (found[1] < today) return `期限 ${found[1]} を過ぎている`
  return null
}

const DAY = 24 * 60 * 60 * 1000

/** The exceptions whose date is within `days` of `today` and not yet past: once it is, every merge stops. */
export function expiringWithin(exceptions, today, days) {
  return exceptions.filter(e => e.until && e.until >= today && Date.parse(e.until) - Date.parse(today) <= days * DAY)
}

/** Every exception to a guard in the given files ({ file → text }), each with its problem (or null). */
export function findExceptions(texts, gateFiles, today) {
  const out = []
  const guarded = new RegExp(`eslint-disable(?:-next-line|-line)?(?:\\s+([^*\\n]*?))?\\s*(?:--|\\*/|$)`)
  for (const [file, text] of Object.entries(texts)) {
    const lines = text.split('\n')
    if (file === BASELINE_PATH) {
      const header = lines.filter(l => l.startsWith('#'))
      out.push({ file, line: 1, what: 'ratchet baseline', ...noted(header, today) })
      continue
    }
    if (file === AREA_ALLOWANCES) {
      lines.forEach((l, i) => {
        if (l.trim() && !l.trim().startsWith('#')) out.push({ file, line: i + 1, what: 'service-area allowance', ...noted([l], today) })
      })
      continue
    }
    if (file === MAIL_READ_ALLOWANCES) {
      const start = lines.findIndex(l => l.startsWith('const MAIL_READ_FILES'))
      for (let i = start + 1; start >= 0 && i < lines.length && !lines[i].startsWith('}'); i++) {
        if (/:\s*[1-9]\d*,?\s*$/.test(lines[i])) out.push({ file, line: i + 1, what: 'mail-read allowance', ...noted([lines[i], lines[i - 1]], today) })
      }
      continue
    }
    lines.forEach((l, i) => {
      const m = l.match(guarded)
      if (!m || !/^\s*(\/\/|\/\*|.*\/\/\s*eslint-disable|.*\/\*\s*eslint-disable)/.test(l)) return
      const rules = (m[1] ?? '').split(',').map(s => s.trim()).filter(Boolean)
      const hitsGuard = rules.length === 0 || rules.some(r => GUARD_RULES.includes(r))
      if (!hitsGuard && !gateFiles.has(file)) return
      out.push({ file, line: i + 1, what: `eslint-disable ${rules.join(', ') || '(all)'}`, ...noted([l, lines[i - 1]], today) })
    })
  }
  return out
}

/** The files a test's relative strings (imports, mocks) resolve to, as real paths without extension. */
function reachedBy(file, text) {
  const out = new Set()
  for (const [, spec] of text.matchAll(/['"`](\.{1,2}\/[^'"`\n]+)['"`]/g)) {
    const base = path.resolve(path.dirname(path.join(ROOT, file)), spec).replace(/\.(js|ts|tsx|mjs)$/, '')
    try { out.add(path.join(fs.realpathSync(path.dirname(base)), path.basename(base))) } catch { /* not a file */ }
  }
  return out
}

/** Test files that reach a file: an import resolving to it, or a string naming its path. */
function testsReaching(target, tests) {
  const noExt = target.replace(/\.[^.]+$/, '')
  const inside = noExt.split('/').slice(1).join('/') // `src/services/x` as a package's own test writes it
  const real = fs.realpathSync(path.join(ROOT, target)).replace(/\.[^.]+$/, '')
  return tests.filter(({ text, reaches }) => text.includes(noExt) || (inside.includes('/') && text.includes(inside)) || reaches.has(real))
    .map(t => t.file)
}

export function collect(today = new Date().toISOString().slice(0, 10)) {
  const files = tracked().filter(f => isCode(f) && fs.existsSync(path.join(ROOT, f)))
  const tests = files.filter(isTest).map(file => { const text = read(file); return { file, text, reaches: reachedBy(file, text) } })
  const gateFiles = new Set(GATES.map(g => g.file))
  const gates = GATES.map(g => ({
    ...g,
    header: read(g.file).split('\n')[0].replace(/^\/\/\s*/, ''),
    tests: testsReaching(g.file, tests),
  }))
  const baseline = parseBaseline(fs.readFileSync(BASELINE_FILE, 'utf8'))
  const ratchet = Object.entries(KINDS).map(([kind, why]) => ({
    kind, why, count: Object.values(baseline).reduce((n, c) => n + (c[kind] ?? 0), 0),
  }))
  const lint = GUARD_RULES.map(rule => ({
    rule,
    why: rule.startsWith('guardrails/') ? guardrails.rules[rule.slice(11)].meta.docs?.description ?? '' : '',
    configs: ESLINT_CONFIGS.filter(c => fs.existsSync(path.join(ROOT, c)) && read(c).includes(`'${rule}'`)),
  }))
  const pathTests = files.filter(f => /-paths\.test\.(ts|mjs)$/.test(f))
  const structural = [...STRUCTURAL_TESTS, ...pathTests].filter(f => fs.existsSync(path.join(ROOT, f)))
    .map(file => ({ file, what: summary(read(file)) }))
  const decisions = tests.map(({ file, text }) => ({
    file,
    names: [...text.matchAll(/(?:^|[\s(])(?:it|test)(?:\.\w+)?\(\s*(['"`])((?:(?!\1).)*)\1/gmu)].map(m => m[2]).filter(n => JAPANESE.test(n)),
  })).filter(d => d.names.length)
  // shared/guardrails/ itself is left out of the eslint-disable scan: its self-tests spell exceptions as text.
  const scanned = Object.fromEntries(files.filter(f => !f.startsWith('shared/guardrails/')).map(f => [f, read(f)]))
  for (const f of [BASELINE_PATH, MAIL_READ_ALLOWANCES, AREA_ALLOWANCES]) scanned[f] = read(f)
  const exceptions = findExceptions(scanned, gateFiles, today)
  return { gates, ratchet, lint, structural, decisions, exceptions }
}

const cell = s => String(s).replaceAll('|', '\\|').replaceAll('\n', ' ')

export function toMarkdown(map) {
  const out = ['# ルールと、それを守らせているもの（コードから生成）', '']
  out.push('## ゲート（shared/guardrails/gates/）', '', '| ゲートのファイル | 外すと起きる事故 | 守りの型 | 触れているテスト |', '|---|---|---|---|')
  for (const g of map.gates) out.push(`| ${g.file} | ${cell(g.header.replace(/^これを外すと起きる事故：/, ''))} | ${g.types.join(', ') || '—'} | ${g.tests.length ? g.tests.join('<br>') : '**なし**'} |`)
  out.push('', '## 数が減るだけの点検（unguarded-calls.mjs）', '', '| 種類 | 今の数 | なぜ |', '|---|---|---|')
  for (const r of map.ratchet) out.push(`| ${r.kind} | ${r.count} | ${cell(r.why)} |`)
  out.push('', '## lint の決まり', '', '| ルール | 設定 | なぜ |', '|---|---|---|')
  for (const l of map.lint) out.push(`| ${l.rule} | ${l.configs.join(', ') || '—'} | ${cell(l.why)} |`)
  out.push('', '## 構造のテスト', '', '| テスト | 何を見るか |', '|---|---|')
  for (const s of map.structural) out.push(`| ${s.file} | ${cell(s.what)} |`)
  out.push('', '## 例外（理由・期限・承認）', '', '| 場所 | 何 | 状態 |', '|---|---|---|')
  for (const e of map.exceptions) out.push(`| ${e.file}:${e.line} | ${e.what} | ${e.problem ? `**${e.problem}**` : 'ok'} |`)
  const total = map.decisions.reduce((n, d) => n + d.names.length, 0)
  out.push('', `## 判断を名前にしたテスト（日本語の名前、${total} 件・${map.decisions.length} ファイル）`, '')
  for (const d of map.decisions) out.push(`<details><summary>${d.file}（${d.names.length}）</summary>`, '', ...d.names.map(n => `- ${n}`), '', '</details>')
  return out.join('\n') + '\n'
}

export function problems(map) {
  return [
    ...map.gates.filter(g => !g.tests.length).map(g => `${g.file}: このゲートのファイルに触れるテストがない（外しても落ちるテストがない）`),
    ...map.exceptions.filter(e => e.problem).map(e => `${e.file}:${e.line}: ${e.what}: ${e.problem}`),
  ]
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const map = collect()
  process.stdout.write(toMarkdown(map))
  const today = new Date().toISOString().slice(0, 10)
  const ahead = process.argv.indexOf('--expiring')
  const soon = expiringWithin(map.exceptions, today, ahead < 0 ? 30 : Number(process.argv[ahead + 1]))
  for (const e of soon) console.error(`::warning file=${e.file},line=${e.line}::例外の期限が ${e.until} に切れます（過ぎると全部のマージが止まります）: ${e.what}`)
  if (ahead >= 0 && soon.length) process.exit(1)
  if (process.argv.includes('--check')) {
    const found = problems(map)
    for (const p of found) console.error(`::error::rule map: ${p}`)
    process.exit(found.length ? 1 : 0)
  }
}
