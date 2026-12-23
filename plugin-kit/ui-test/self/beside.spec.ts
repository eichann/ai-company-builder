/** `acb-kit beside`: two demos pictured step by step, side by side, at one window size. Run by the kit's `test:ui`. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { SAMPLE_DATA, SAMPLE_DIR } from '../../src/create'
import { buildDemo } from '../../src/demo/export'
import { BESIDE_SIZE, besideDemos } from '../../src/demo/beside'

const ACB_ONLY = join(SAMPLE_DIR, '..', '..', 'sample-acb-only')

test('2つのデモを手順ごとに、整ってから同じ窓の大きさで撮り、左と右を取り違えずに1枚のページに並べる（良し悪しは判定しない）', async () => {
  test.setTimeout(300_000)
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-beside-'))
  try {
    const left = join(root, 'left.html')
    const right = join(root, 'right.html')
    writeFileSync(left, await buildDemo({ dir: SAMPLE_DIR, data: SAMPLE_DATA, script: join(SAMPLE_DIR, '..', 'demo', 'sample-corporate-sales', 'script.yaml') }))
    writeFileSync(right, await buildDemo({ dir: join(ACB_ONLY, 'sample-time-sheet@0.1.0'), data: join(ACB_ONLY, 'sample-time-sheet.sample.json'), script: join(ACB_ONLY, 'demo', 'script.yaml') }))
    const out = join(root, 'beside')
    const r = await besideDemos(left, right, out)
    expect(r.problems).toEqual([])
    const titles = (side: 'a' | 'b') => r.rows.map(row => row[side]?.title).filter(Boolean)
    expect(titles('a')).not.toEqual(titles('b'))
    for (const row of r.rows) for (const s of [row.a, row.b]) if (s) {
      expect(s.settled, s.title).toBe(true)
      expect(s.check, s.title).not.toMatch(/開いています|待って/)
    }
    const png = readFileSync(join(out, r.rows[0].a!.file))
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([BESIDE_SIZE.width, BESIDE_SIZE.height])
    const page = readFileSync(r.index, 'utf8')
    expect(page).toContain('良し悪しは判定していません')
    expect([...page.matchAll(/class="row"/g)]).toHaveLength(r.rows.length)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
