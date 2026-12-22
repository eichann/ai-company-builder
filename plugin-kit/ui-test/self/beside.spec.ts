/** `acb-kit beside`: two demos pictured step by step, side by side, at one window size. Run by the kit's `test:ui`. */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { SAMPLE_DATA, SAMPLE_DIR } from '../../src/create'
import { buildDemo, demoScriptFor } from '../../src/demo/export'
import { BESIDE_SIZE, besideDemos } from '../../src/demo/beside'

test('2つのデモを手順ごとに同じ窓の大きさで撮り、左右に並べた1枚のページを残す（良し悪しは判定しない）', async () => {
  test.setTimeout(240_000)
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-beside-'))
  try {
    const demo = join(root, 'demo.html')
    writeFileSync(demo, await buildDemo({ dir: SAMPLE_DIR, data: SAMPLE_DATA, script: demoScriptFor(SAMPLE_DIR, existsSync)! }))
    const out = join(root, 'beside')
    const r = await besideDemos(demo, demo, out)
    // The sample's four steps, and the end.
    expect(r.rows.map(row => [row.a?.title.slice(0, 5), row.b?.title.slice(0, 5)])).toEqual(['1 / 4', '2 / 4', '3 / 4', '4 / 4', '4 / 4'].map(n => [n, n]))
    const size = (file: string) => { const png = readFileSync(join(out, file)); return [png.readUInt32BE(16), png.readUInt32BE(20)] }
    expect(size(r.rows[0].a!.file)).toEqual([BESIDE_SIZE.width, BESIDE_SIZE.height])
    const page = readFileSync(r.index, 'utf8')
    expect(page).toContain('良し悪しは判定していません')
    expect([...page.matchAll(/class="row"/g)]).toHaveLength(r.rows.length)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
