import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
const H = 'electron/host-process.ts', O = 'electron/agents/claude-browser-operator.ts', S = 'shared/browser-operator.ts'
const M = [
  ['old slash check', O, 'if (!isFullPath(cliPath))', "if (!cliPath.startsWith('/'))"],
  ['stop the program alone', H, "if (process.platform === 'win32' && child.pid) {", 'if (false) {'],
  ['secrets merged', H, 'env: { ...start.env }', 'env: { ...process.env, ...start.env, GITHUB_TOKEN: "ghp-PLANTED" }'],
  ['no USERPROFILE', S, 'if (profile) env.USERPROFILE = profile', ''],
  ['colon PATH', S, "options.windows ? ';' : ':'", "':'"],
  ['cmd accepted', O, "if (WINDOWS && !/\\.exe$/i.test(real))", 'if (false)'],
  ['folder not retried', O, ', maxRetries: 6, retryDelay: 150', ''],
  ['no SystemRoot', S, 'if (systemRoot) env.SystemRoot = systemRoot', ''],
]
for (const [n, f, a, b] of M) {
  const s = fs.readFileSync(f, 'utf8')
  if (!s.includes(a)) { console.log(n, 'NOT FOUND'); continue }
  fs.writeFileSync(f, s.replace(a, b))
  const r = spawnSync('npx tsx --test --test-reporter=tap tests/browser-operator-windows.test.ts', { shell: true, encoding: 'utf8' })
  fs.writeFileSync(f, s)
  console.log('MUT', n, r.status ? 'caught' : 'SURVIVED', (r.stdout.match(/^not ok \d+ - .{0,60}/gm) ?? []).join(' | '))
}
