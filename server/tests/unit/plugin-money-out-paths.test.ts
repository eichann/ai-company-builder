/**
 * Every way a value leaves ACB through a connector's write goes through the yen check (#1268) on exactly what is sent:
 * `notWholeYen` (plugin-operation-sending.ts, `moneyPropertiesNotWholeYen`) right before the outside call. Every path
 * that writes — an update run directly or after approval, a record created directly or after approval, an attached
 * create, an undo — sends through `sendAndSettle` / `sendCreate`, so values made there (a translation, a title, a
 * correlation value, a kept request, the outside's earlier value) are all checked once. The scan finds each outside
 * call that carries values and fails when one appears that does not ask first. Files are named without their folder.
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

/** A connector call that writes values outside (a declared call speaks for itself: no mapped value, plugin-calls.ts). */
const WRITES = /endpoint:\s*'(update|create)'/g

describe('外へ送る経路は、どれも送る直前の円の確かめを通る（新しい経路が飛ばすと落ちる）', () => {
  const writes = sources.flatMap(s => [...s.text.matchAll(WRITES)].map(m => ({ file: s.file, kind: m[1], at: m.index ?? 0, text: s.text })))

  it('値を外へ書く呼び出しは、更新と作成の1つずつだけ（足すなら、ここで確かめを通す）', () => {
    expect(writes.map(w => `${w.file} ${w.kind}`).sort()).toEqual(['plugin-operation-sending.ts create', 'plugin-operation-sending.ts update'])
  })

  it('それぞれ、呼び出す前に送る値そのものを確かめ、確かめに通らなければ送らずに終わる', () => {
    for (const w of writes) {
      const fn = w.text.slice(w.text.lastIndexOf('async function', w.at), w.at)
      expect(fn, `${w.file} ${w.kind}`).toMatch(/if \(notWholeYen\([^)]*, written\)\) return /)
    }
    const sending = sources.find(s => s.file === 'plugin-operation-sending.ts')!.text
    expect(sending).toMatch(/function notWholeYen\([\s\S]*?moneyPropertiesNotWholeYen\(/)
  })

  it('取り消しと作り直しも、ほかの経路と同じ送り口を通る（自分で外へ書かない）', () => {
    const undo = sources.find(s => s.file === 'plugin-operation-undo.ts')!.text
    expect(undo).toMatch(/sending\.sendAndSettle\(/)
  })
})
