/**
 * The demo's 「AI の出力（記録）」 band (src/demo/ai-band.ts): folded to one line by default so it never fills the screen
 * (12/22 trial: every argument in one band took a third of it), the script choosing what that line shows (`ai_shows:`),
 * only fields the output really wrote, and values as people read them (a choice by its label, a person by name).
 */
import { strict as assert } from 'node:assert'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { demoScriptFor } from '../src/demo/export'
import { AI_BAND_VALUE_MAX, aiBandBrief, aiBandFull } from '../src/demo/ai-band'
import { readDemoScript } from '../src/demo/script'
import { loadPlugin } from '../src/load'
import { slotsOf } from '../src/preview-server'

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })
const SCRIPT_DIR = join(demoScriptFor(SAMPLE_DIR, existsSync)!, '..')
const LONG = '見積もりを2案にして金曜までに送る。席多めの案は、受発注の入力が減る分の時間も書き添える'

/** The sample with its AI action also writing the confidence, and the script's AI step given `aiShows` (a YAML line or none). */
function read(aiShows: string | null) {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-ai-band-'))
  roots.push(root)
  const dir = join(root, 'sample-corporate-sales@0.1.0')
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  const deal = join(dir, 'types', 'deal.md')
  writeFileSync(deal, readFileSync(deal, 'utf8').replace('who: [ai], args: { next_step: text } }', 'who: [ai], args: { next_step: text, confidence: choice } }'))
  cpSync(SCRIPT_DIR, join(root, 'demo'), { recursive: true })
  const out = join(root, 'demo', 'ai', 'reflect-meeting.json')
  const ai = JSON.parse(readFileSync(out, 'utf8'))
  writeFileSync(out, JSON.stringify({ ...ai, args: { next_step: LONG, confidence: 'a' } }))
  const script = join(root, 'demo', 'script.yaml')
  if (aiShows !== null) writeFileSync(script, readFileSync(script, 'utf8').replace('    ai: ai/reflect-meeting.json\n', `    ai: ai/reflect-meeting.json\n    ai_shows: ${aiShows}\n`))
  const loaded = loadPlugin(dir, SAMPLE_DATA)
  return readDemoScript(script, loaded, slotsOf(loaded))
}
const aiStep = (r: ReturnType<typeof read>) => { assert.ok(r.ok, r.ok ? '' : r.problems.join('\n')); return r.script.steps.find(s => s.ai)!.ai! }

test('folded, the band names what the AI wrote without its long values; opened, every value as people read it', () => {
  const ai = aiStep(read(null))
  assert.equal(aiBandBrief(ai), '「打ち合わせの反映を終える」 次のアクション・確度を書きました')
  assert.ok(!aiBandBrief(ai).includes(LONG.slice(0, 10)))
  // A choice by its label, never the stored option.
  assert.match(aiBandFull(ai), /確度: A（高）/)
  assert.ok(aiBandFull(ai).includes(LONG))
})

test('ai_shows picks the fields of the folded line, in its order, a long value cut short', () => {
  const ai = aiStep(read('[confidence, next_step]'))
  assert.equal(aiBandBrief(ai), `「打ち合わせの反映を終える」 確度: A（高）、次のアクション: ${LONG.slice(0, AI_BAND_VALUE_MAX)}…`)
})

test('ai_shows names only fields this output wrote, and needs an output', () => {
  const r = read('[amount]')
  assert.ok(!r.ok)
  assert.match(r.problems.join('\n'), /ai_shows の「amount」は、この AI の出力に無い欄です（next_step・confidence）/)
  const empty = read('[]')
  assert.ok(!empty.ok)
  assert.match(empty.problems.join('\n'), /ai_shows は、たたんだ帯に出す欄の名前の並びです/)
})

test('a number in the band reads as people write it (「1,800,000」, never 1800000)', () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-ai-band-'))
  roots.push(root)
  const dir = join(root, 'sample-corporate-sales@0.1.0')
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  const deal = join(dir, 'types', 'deal.md')
  // An AI writes an amount it proposes (a plain number; the money field itself only through an approval).
  writeFileSync(deal, readFileSync(deal, 'utf8')
    .replace('who: [ai], args: { next_step: text } }', 'who: [ai], args: { next_step: text, plan_amount: number } }')
    .replace('  amount:', '  plan_amount: { label: 金額の案, kind: number, source: server }\n  amount:'))
  cpSync(SCRIPT_DIR, join(root, 'demo'), { recursive: true })
  const out = join(root, 'demo', 'ai', 'reflect-meeting.json')
  writeFileSync(out, JSON.stringify({ ...JSON.parse(readFileSync(out, 'utf8')), args: { next_step: '見積もりを送る', plan_amount: 1800000 } }))
  const script = join(root, 'demo', 'script.yaml')
  writeFileSync(script, readFileSync(script, 'utf8').replace('    ai: ai/reflect-meeting.json\n', '    ai: ai/reflect-meeting.json\n    ai_shows: [plan_amount]\n'))
  const loaded = loadPlugin(dir, SAMPLE_DATA)
  const ai = aiStep(readDemoScript(script, loaded, slotsOf(loaded)))
  assert.equal(aiBandBrief(ai), '「打ち合わせの反映を終える」 金額の案: 1,800,000')
  assert.match(aiBandFull(ai), /金額の案: 1,800,000/)
})
