/**
 * `acb-kit made-up <version folder> --from <the person's words> [--report <what the builder hands over>]`: a page of what
 * the AI settled with nobody having said it. It tells and never stops a build: `check` does not know of it.
 *
 * The person's words go to the AI this command runs in and to no other (it has them already): with another one the
 * answer would not be worth handing a customer's words to a second company. The page holds them too, so it is written in
 * the kit's own place, which git leaves out.
 * To throw it away: this folder, its test and its case in cli.ts.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { checkFolder } from '../checker'
import { inOrder, onThisPc, runsThis } from '../look/judges'
import { decisionsOf } from './decisions'
import { placeDecisions, writtenRules, type Ask, type Texts } from './find'
import { madeUpPage, sectionsOf } from './page'

/** Each of the two questions: 40-100 seconds in the trial. */
const LONGEST_MS = 300_000
const MODELS: Readonly<Record<string, string>> = { claude: 'claude-sonnet-5-6', codex: 'gpt-6.3-astra' }

/** A JSON (a 「仕事の説明」) is read as the words in it: what is quoted is compared with those, not with `\n`. */
const wordsOf = (v: unknown): string[] => (typeof v === 'string' ? [v] : typeof v === 'object' && v !== null ? Object.values(v).flatMap(wordsOf) : [])
function readWords(file: string): string {
  const text = readFileSync(file, 'utf8')
  return file.endsWith('.json') ? wordsOf(JSON.parse(text)).join('\n') : text
}

function askHere(): Ask {
  const may = inOrder()
  const judge = may.find(j => runsThis(j)) ?? may.find(onThisPc)
  if (!judge) throw new Error('この PC に、使える AI が見つかりません')
  return (text, schema) => judge.ask({ model: MODELS[judge.id], text, schema, longestMs: LONGEST_MS })
}

export async function madeUpCommand(dir: string, from: readonly string[], report: string | undefined, out: string | undefined, ask?: Ask): Promise<number> {
  const not = (why: string) => { console.error(`AI が決めた事は確かめていません（${why}）`); return 1 }
  try {
    const { manifest, types, pkg } = checkFolder(dir)
    if (!manifest) return not('宣言に直す所があります。先に acb-kit check を通してください')
    const texts: Texts = { source: from.map(readWords).join('\n\n'), report: report === undefined ? '' : readWords(report), written: [...Object.entries(pkg.steps), ...Object.entries(pkg.functions ?? {})].map(([name, text]) => `--- ${name}\n${text}`).join('\n\n') }
    if (texts.source.trim() === '') return not('元の文章が空です')
    const asked = ask ?? askHere()
    const [placed, written] = await Promise.all([placeDecisions(decisionsOf(manifest, types), texts, asked), writtenRules(texts, asked)])
    const page = { title: manifest.label, placed, written }
    const file = out ?? join('.acb-kit', 'made-up', `${basename(resolve(dir)).replace('@', '-')}.html`)
    mkdirSync(dirname(resolve(file)), { recursive: true })
    writeFileSync(file, madeUpPage(page))
    const lines = sectionsOf(page).flatMap(s => [...s.waits, ...s.lines])
    console.log(`AI が決めた事 ${lines.length}件: ${file}（開くだけで見られます）`)
    for (const l of lines) console.log(`- ${l.text}${'near' in l && l.near !== undefined ? `（近い元の言葉：${l.near}）` : ''}`)
    return 0
  } catch (err) { return not(err instanceof Error ? err.message : String(err)) }
}
