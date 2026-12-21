/** `acb-kit test-ui --shots`: what is pictured and how the page lines it up. Only its own project is run here. Run by the kit's `test:ui`. */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { SAMPLE_DATA, SAMPLE_DIR } from '../../src/create'
import { demoScriptFor } from '../../src/demo/export'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

test('画面ごとに2つの幅、台本の手順ごとに押す前と後が並んだ写真が残り、良し悪しは判定しない', () => {
  test.setTimeout(90_000)
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-shots-test-'))
  try {
    const out = join(root, 'shots')
    const cli = createRequire(join(KIT, 'package.json')).resolve('@playwright/test/cli')
    const r = spawnSync(process.execPath, [cli, 'test', '--config', join(KIT, 'ui-test', 'playwright.config.ts'), '--project', 'shots', '--output', join(root, 'results')], {
      encoding: 'utf8', timeout: 80_000, env: { ...process.env, CI: '', ACB_KIT_PLUGIN: SAMPLE_DIR, ACB_KIT_DATA: SAMPLE_DATA, ACB_KIT_DEMO: demoScriptFor(SAMPLE_DIR, existsSync)!, ACB_KIT_SHOTS: out },
    })
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain('良し悪しは判定していません')
    const html = readFileSync(join(out, 'index.html'), 'utf8')
    const rows = [...html.matchAll(/<section><h2>(.*?)<\/h2>[\s\S]*?<\/section>/g)].map(m => [m[1], [...m[0].matchAll(/<figcaption>(.*?)<\/figcaption>/g)].map(c => c[1])])
    expect(rows).toEqual([
      ['タブ「案件」', ['幅 1280', '幅 390']],
      // The sample has three deals: the section is pictured on the first.
      ['「案件の進み」— みほん商事 新規導入', ['幅 1280', '幅 390']],
      ['台本 1 / 4「会議が終わる」', ['［打ち合わせをした］を押す前', '［打ち合わせをした］を押したあと']],
      ['台本 2 / 4「AI が案を出す」', ['開いたところ']],
      ['台本 3 / 4「営業が承認する」', ['［決める］を押す前', '［決める］を押したあと']],
      ['台本 4 / 4「反映」', ['開いたところ']],
    ])
    const width = (file: string) => readFileSync(join(out, file)).readUInt32BE(16)
    expect([width('screen-1-1280.png'), width('screen-1-390.png'), width('demo-1-after.png')]).toEqual([1280, 390, 1280])
    expect(readFileSync(join(out, 'demo-1-before.png')).equals(readFileSync(join(out, 'demo-1-after.png')))).toBe(false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
