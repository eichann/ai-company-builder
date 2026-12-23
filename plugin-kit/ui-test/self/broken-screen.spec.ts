/**
 * What `acb-kit test-ui` says about a screen that never loads (two of its scripts declare one name): the browser's own
 * error first, in the kit's smoke test and beside a plugin's own spec that failed for it. Run by the kit's `test:ui`.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { ACB_ONLY_DATA, ACB_ONLY_DIR } from '../../src/create'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

test('読み込めていない画面は、「橋を呼びませんでした」ではなく画面のエラーを言う', () => {
  test.setTimeout(120_000)
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-broken-'))
  try {
    const dir = join(root, 'sample-team-requests@0.1.0')
    cpSync(ACB_ONLY_DIR, dir, { recursive: true })
    copyFileSync(ACB_ONLY_DATA, join(root, 'sample-team-requests.sample.json'))
    writeFileSync(join(dir, 'ui', 'twice.js'), 'const sameName = 1\n')
    const screen = join(dir, 'ui', 'index.html')
    writeFileSync(join(dir, 'ui', 'index.js'), `const sameName = 2\n${readFileSync(join(dir, 'ui', 'index.js'), 'utf8')}`)
    const html = readFileSync(screen, 'utf8').replace(/(<script[^>]*src="\.\/)index\.js("[^>]*><\/script>)/, '$1twice.js$2$1index.js$2')
    expect(html).toContain('twice.js')
    writeFileSync(screen, html)
    const specs = join(root, 'specs')
    mkdirSync(specs)
    writeFileSync(join(specs, 'package.json'), '{ "type": "module" }')
    writeFileSync(join(specs, 'own.spec.ts'), `import { test, expect } from ${JSON.stringify(join(KIT, 'ui-test', 'fixtures'))}
test('own spec', async ({ kit }) => {
  const frame = await kit.open(kit.slots[0].id)
  await expect(frame.getByText('この文字は出ない')).toBeVisible({ timeout: 1000 })
})
`)
    const r = spawnSync(process.execPath, [join(KIT, 'bin', 'acb-kit.mjs'), 'test-ui', dir, '--data', join(root, 'sample-team-requests.sample.json'), '--specs', specs], { encoding: 'utf8', env: { ...process.env, CI: '', FORCE_COLOR: '0' } })
    const out = r.stdout + r.stderr
    expect(r.status, out).toBe(1)
    const smoke = /\n\s+1\) \[smoke\][\s\S]*?(?=\n\s+2\) )/.exec(out)?.[0] ?? ''
    expect(smoke, out).toContain("Identifier 'sameName' has already been declared")
    expect(smoke).not.toContain('画面が橋を一度も呼びませんでした（acb-bridge.js を読み込んでいますか）\n')
    // Said once: the first-day test of the same screen does not say the same error again.
    expect(out).not.toContain('記録がまだない会社で、画面でエラーが出ました')
    const own = /\n\s+2\) \[plugin\][\s\S]*/.exec(out)?.[0] ?? ''
    expect(own, out).toMatch(/この画面で出ていたエラー:\s+- error: .*sameName/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
