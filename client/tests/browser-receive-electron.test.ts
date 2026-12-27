/**
 * A file a site hands out, in the app's real window: received whichever way the site does it when the AI's press brought it
 * from the site's own page, refused in every other case, and nothing of it left on the disk nor in the person's own
 * downloads folder (tests/browser-window-harness/receive.ts). The rules one by one: browser-receive-file.test.ts.
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeTempDir, stopWithTempDirs } from '../../shared/testing/temp-dirs'
import { electronEnv } from './electron-env'
import { electronPath, skip } from './real-electron'

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
interface Case { said: string | null; got: string[]; more: unknown; left: string[]; downloads: string[]; windows: number; order: string[] }
let result: Record<string, Case> & { own?: unknown }

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
    server.on('error', reject)
  })
}

before(async () => {
  if (skip) return
  const dir = makeTempDir('acb-receive-window-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test, DNS:files.op.test, DNS:store.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electronPath(), [path.join(clientDir, 'tests/browser-window-harness/receive.ts')], {
      cwd: clientDir,
      env: electronEnv({ BROWSER_TEST_DIR: dir, BROWSER_TEST_PORT: String(port) }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    stopWithTempDirs(child)
    let out = ''
    child.stdout.on('data', chunk => { out += chunk; if (process.env.CI) process.stdout.write(chunk) })
    child.stderr.on('data', chunk => { out += chunk })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 330_000)
    child.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)); else resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  const read = JSON.parse(text) as typeof result & { error?: string }
  assert.equal(read.error, undefined, read.error)
  result = read
})

const seen = (names: string[]) => Object.fromEntries(names.map(n => [n, [result[n].said, ...result[n].got]]))
const all = (names: string[], ...as: Array<string | null>) => Object.fromEntries(names.map(n => [n, as]))

test('received, whichever way the page hands it out: by an address, made by the page, in a window of its own, after asking the site', { skip }, () => {
  const byAddress = ['リンク', '名前つき', '転送', '別の窓', '遅い', '条件で出力', '移動', '窓で開く', '枠で開く', '聞いてから開く', 'Enter']
  assert.deepEqual(seen(byAddress), all(byAddress, 'file-received', '売上一覧.csv 28 true 1,みほん商店'))
  assert.deepEqual(seen(['ページで作る', '読んでから作る', 'データ', '大きめ']), {
    'ページで作る': ['file-received', 'made.csv 15 true 1,made'],
    '読んでから作る': ['file-received', 'fetched.csv 18 true 1,fetched'],
    'データ': ['file-received', 'data.csv 7 true '],
    '大きめ': ['file-received', `売上一覧.csv ${20 * 1024 * 1024} true `],
  })
  const packed = ['圧縮', '圧縮と大きさ']
  assert.deepEqual(seen(packed), all(packed, 'file-received', `売上一覧.csv ${28 + 5000 * 19} true 1,みほん商店`), 'packed for the way: whole, and as it is unpacked')
  assert.deepEqual([result['別の窓'].windows, result['窓で開く'].windows], [1, 1], 'the window that only brought it is gone')
})

test('told and not received: too large, cut off, of a kind nobody reads, two at once, of another\'s frame, or not of this press', { skip }, () => {
  assert.deepEqual(seen(['大きすぎ', '途中で切れる', '表計算', '二つ', 'よその枠が作る', '遅れて作る', '遅れて開く', '人が押す']), {
    '大きすぎ': ['larger-than-100mb'], '途中で切れる': ['broken-off'], '表計算': ['excel-not-readable'], '二つ': ['several-files-none-received'],
    'よその枠が作る': ['from-another-place'], '遅れて作る': ['not-from-this-press'], '遅れて開く': ['not-from-this-press'], '人が押す': ['person-used-the-window'],
  })
})

test('what the window stops before there is a file stays stopped: a form that sends, another place', { skip }, () => {
  for (const name of ['送信して出力', '別の場所', 'よその置き場']) {
    assert.deepEqual(seen([name]), all([name], null))
    assert.notEqual((result[name].more as unknown[])[1], null, `${name}: the operator is told`)
  }
})

test('nothing for a run that receives none, nor once the window is given back; one on its way ends with the window and with its gate', { skip }, () => {
  assert.deepEqual(seen(['受け取り役なし', '返した後']), all(['受け取り役なし', '返した後'], null))
  assert.deepEqual(seen(['途中で閉じる', '途中で守りが外れる']), all(['途中で閉じる', '途中で守りが外れる'], 'stopped'))
})

test('nothing where the AI is not enclosed: not begun, and one on its way ends as the enclosure goes', { skip }, () => {
  assert.deepEqual(seen(['囲いがない', '途中で囲いが外れる']), all(['囲いがない', '途中で囲いが外れる'], 'not-safe-on-this-computer'))
})

test('nothing stays on the disk nor in the person\'s downloads folder, and their own download is theirs', { skip }, () => {
  const { own, ...cases } = result
  for (const [name, r] of Object.entries(cases as Record<string, Case>)) assert.deepEqual([r.left, r.downloads], [[], []], name)
  assert.deepEqual(own, { state: 'completed', text: 'no,name\r\n1,みほん商店\r\n', downloads: [], left: [], at: true })
})
