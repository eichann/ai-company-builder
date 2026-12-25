/**
 * `acb-kit look <version folder>`: the pictures (taken from the preview: the sample company on the fake bridge, never a
 * real one), the AI on this PC that passed its exam, and what it says. See look.ts for the look itself.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { dataSourceProblem, strayContacts } from '../demo/guard'
import { demoScriptFor } from '../demo/export'
import { notFit } from './exam/result'
import { JUDGES, onThisPc } from './judges'
import { look, notLooked, type Picture } from './look'
import { readRecord, writeRecord } from './record'
import { KIT } from './standard'

/** Beside the folder's other work (never in git): this PC's own. */
const RECORD = join('.acb-kit', 'look.json')
/** What `test-ui --shots` leaves for this: each place once, at the width an app's window has. */
export const SCREENS_FILE = 'screens.json'

/** Pictures alone (no smoke test, no demo script): the shots project of the kit's screen tests. */
function takePictures(dir: string, data: string, out: string): boolean {
  const cli = createRequire(join(KIT, 'package.json')).resolve('@playwright/test/cli')
  // Its AI's runs (a screen that shows them has nothing to show without), not played.
  const script = demoScriptFor(dir, existsSync)
  const r = spawnSync(process.execPath, [cli, 'test', '--config', join(KIT, 'ui-test', 'playwright.config.ts'), '--project', 'shots', '--output', join(out, 'results')], {
    stdio: 'ignore', env: { ...process.env, ACB_KIT_PLUGIN: resolve(dir), ACB_KIT_DATA: resolve(data), ACB_KIT_SPECS: '', ACB_KIT_DEMO: script ? resolve(script) : '', ACB_KIT_SHOTS: out, ACB_KIT_SHOTS_SCREENS: '1' },
  })
  return r.status === 0
}

const readPictures = (from: string): Picture[] => (JSON.parse(readFileSync(join(from, SCREENS_FILE), 'utf8')) as Array<{ file: string; title: string; notes: string[] }>)
  .map(s => ({ title: s.title, notes: s.notes, png: readFileSync(join(from, s.file)) }))

/** Prints what the look says. Never throws and gives nothing back: it must not change how the asking command ends. */
export async function lookCommand(dir: string, data: string | null, opts: { shots?: string; skip?: boolean } = {}): Promise<void> {
  const say = (line: string) => console.log(line)
  if (opts.skip) return say(`・ 見た目はまだ確かめていません。人に見せる前に: acb-kit look ${dir}`)
  if (process.env.CI) return say(notLooked('CI では AI を使いません'))
  // Codex runs a command inside its own fence unless the person lets it out: no browser starts there and no AI is reached.
  if (process.env.CODEX_SANDBOX) return say(notLooked('Codex の囲いの中では、ブラウザも AI も動きません。囲いの外で動かす許可をもらって、もう一度 acb-kit look を動かしてください'))
  let made: string | null = null
  try {
    if (!data) return say(notLooked('見本データがありません'))
    // What leaves this PC is a picture of the sample: the same rule as an exported demo (guard.ts), its own addresses too.
    const real = dataSourceProblem(data) ?? strayContacts('', [{ where: '見本データ', text: readFileSync(data, 'utf8') }]).find(p => p.includes('メールアドレス'))
    if (real) return say(notLooked(`本物の人や会社の情報かもしれないので、AI に渡しませんでした。${real}`))
    const here = JUDGES.filter(onThisPc)
    if (here.length === 0) return say(notLooked(`${JUDGES.map(j => j.name).join(' か ')} がこの PC に見つかりません`))
    const judge = here.find(j => notFit(j) === null)
    if (!judge) return say(notLooked(here.map(j => notFit(j)).join('。')))
    let from = opts.shots
    if (!from || !existsSync(join(from, SCREENS_FILE))) {
      from = made = mkdtempSync(join(tmpdir(), 'acb-kit-look-'))
      if (!takePictures(dir, data, made)) return say(notLooked('画面の写真を撮れませんでした。acb-kit test-ui で画面を確かめてください'))
    }
    const pictures = readPictures(from)
    if (pictures.length === 0) return
    say(`別の AI（${judge.name}）が、画面の絵だけを見て確かめています…`)
    const r = await look(resolve(dir).split(sep).pop()!, pictures, judge, readRecord(RECORD))
    for (const l of r.lines) say(l)
    writeRecord(RECORD, r.record)
  } catch (err) {
    say(notLooked(err instanceof Error ? err.message : String(err)))
  } finally { if (made) rmSync(made, { recursive: true, force: true }) }
}
