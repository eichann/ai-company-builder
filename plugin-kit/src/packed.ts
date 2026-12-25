/**
 * The program `acb-kit pack` makes: a plugin's check and its demo, as one file that needs nothing of this repository
 * beside it (no source tree, no installed packages, no first build). One door, one answer: it is asked for the demo of a
 * version folder and says, as one JSON line, either every thing to correct or where the demo is. Nothing has to be
 * called before it.
 *
 *   node acb-kit-demo.mjs <version folder> --out <demo.html> [--data f] [--script f] [--words-ok]
 *
 * What it cannot see it says, and never passes over: it opens no browser, so the script is not played (`played: false`);
 * screens written in React (`ui-src/`) need the kit's builder, so such a version is refused here.
 */
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { checkFolder, type Finding } from './checker'
import { buildDemo, demoScriptFor, DemoRefused } from './demo/export'
import { sampleBeside } from './load'
import { applyWaiverFile, waiversPathFor } from './waivers'

export type PackedAnswer =
  | { ok: true; demo: string; fingerprint: string | null; played: false }
  /** `findings`: the check's (errors and warnings, as `check --strict` stops at); `problems`: why no demo could be made. */
  | { ok: false; findings: Finding[]; problems: string[] }

const VALUED = ['out', 'data', 'script']

async function answer(argv: string[]): Promise<PackedAnswer> {
  const flags = new Map<string, string>()
  const folders: string[] = []
  const stop = (...problems: string[]): PackedAnswer => ({ ok: false, findings: [], problems })
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].startsWith('--') ? argv[i].slice(2) : null
    if (name === null) folders.push(argv[i])
    else if (name === 'words-ok') flags.set(name, 'yes')
    else if (VALUED.includes(name) && argv[i + 1] !== undefined) flags.set(name, argv[++i])
    else return stop(`「${argv[i]}」は使えません`)
  }
  const [dir] = folders
  const out = flags.get('out')
  if (!dir || folders.length > 1 || !out) return stop('使い方: node acb-kit-demo.mjs <版のフォルダ> --out <デモ.html> [--data 見本.json] [--script 台本.yaml] [--words-ok]')
  const folder = basename(resolve(dir))
  if (existsSync(join(dirname(resolve(dir)), 'ui-src', folder))) return stop('ui-src の画面は、この道具では組み立ても確かめもできません。acb-kit（キットのフォルダ）で確かめてください')
  const data = flags.get('data') ?? sampleBeside(dir)
  if (!data) return stop('見本データ（<id>.sample.json）が要ります')
  const checked = checkFolder(dir, data)
  const waivers = waiversPathFor(dir)
  const { findings } = waivers ? applyWaiverFile(waivers, checked.pkg.folderName, checked.findings) : checked
  const stopping = findings.filter(f => f.severity !== 'info')
  if (stopping.length > 0) return { ok: false, findings: stopping, problems: [] }
  const script = flags.get('script') ?? demoScriptFor(dir, existsSync)
  if (!script) return stop('デモの台本（demo/script.yaml）がありません')
  const html = await buildDemo({ dir, data, script, wordsOk: flags.has('words-ok') })
  const to = resolve(out)
  mkdirSync(dirname(to), { recursive: true })
  // Moved in when whole: whoever has the demo open reads the one before or this one, never half of it.
  const making = `${to}.${process.pid}`
  try { writeFileSync(making, html); renameSync(making, to) } finally { rmSync(making, { force: true }) }
  return { ok: true, demo: to, fingerprint: checked.fingerprint, played: false }
}

const done = await answer(process.argv.slice(2)).catch((err: unknown): PackedAnswer =>
  ({ ok: false, findings: [], problems: err instanceof DemoRefused ? err.problems : [err instanceof Error ? err.message : String(err)] }))
// The exit waits for the line to be out (a pipe may take it in parts).
process.stdout.write(`${JSON.stringify(done)}\n`, () => { process.exitCode = done.ok ? 0 : 1 })
