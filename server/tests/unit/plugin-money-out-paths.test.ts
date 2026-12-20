/**
 * Every way a mapped value leaves ACB for the outside system goes through the yen check (#1268): the check is one
 * translation (`acbToExternal`, which judges money by where a value goes — `moneyProperties`) plus the re-check of a
 * kept approval request (`moneyNotWholeYen`). The scan finds each place that records what is sent outside (an
 * operation row's `written`) and fails when a new one appears, or a listed one stops building its values through the
 * check, so a new outbound path cannot skip it. Files are named without their folder (services may move).
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { basename, join, resolve } from 'path'

const SRC = resolve(__dirname, '../../src')

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? filesUnder(p) : p.endsWith('.ts') ? [p] : []
  })
}
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
const sources = filesUnder(SRC).map(f => ({ file: basename(f), text: strip(readFileSync(f, 'utf8')) }))
const textOf = (file: string) => sources.find(s => s.file === file)?.text ?? ''

/** What is about to be sent outside is recorded on the operation row before sending (`written`). */
const SENDS = /written:\s*JSON\.stringify\(|\.written\s*=\s*JSON\.stringify\(/

/** Each file that sends, and how its outside values are made (the decision, written out). */
const PATHS: Record<string, { made: RegExp[]; why: string }> = {
  'plugin-operations.ts': { made: [/acbToExternal\(/, /recordInput\(/], why: 'an update run directly (acbToExternal); a record created directly (recordInput)' },
  'plugin-operation-approvals.ts': { made: [/acbToExternal\(/, /recordInput\(/, /moneyNotWholeYen\(/], why: 'a request is made through acbToExternal / recordInput; a kept update request is read again with moneyNotWholeYen at approval' },
  'plugin-operation-sending.ts': { made: [], why: 'sendNewRecord sends the properties its callers made (recordInput, in the two files above)' },
  'plugin-operation-undo.ts': { made: [], why: 'undo writes back the outside system\'s own earlier values, not a value made in ACB' },
}

describe('外へ送る経路は、どれも円の確かめを通る（新しい経路が飛ばすと落ちる）', () => {
  it('外へ送る値を記録する所は、決めた一覧のとおり（経路を足すなら、ここに値の作り方を書く）', () => {
    expect(sources.filter(s => SENDS.test(s.text)).map(s => s.file).sort()).toEqual(Object.keys(PATHS).sort())
  })

  it('一覧の経路は、外へ送る値を円の確かめを通して作る', () => {
    for (const [file, { made, why }] of Object.entries(PATHS)) for (const re of made) expect(textOf(file), `${file}: ${why}`).toMatch(re)
  })

  it('記録を作る時の値（recordInput）も、更新と同じ1つの訳し方（acbToExternal）を通る', () => {
    expect(textOf('plugin-operation-inputs.ts')).toMatch(/export function recordInput\([\s\S]*?acbToExternal\(/)
  })

  it('承認の時の確かめは、欄の名前ではなく対応表の外の項目で金額を見分ける（対応表を渡している）', () => {
    expect(textOf('plugin-operation-approvals.ts')).toMatch(/moneyNotWholeYen\([^;]*mapping\.objects\[[^\]]+\]\?\.fields/)
  })
})
