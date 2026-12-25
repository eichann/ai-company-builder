/**
 * `pnpm look-exam [claude|codex]`: try a judge's eye on the pictures and keep the counts (result.json), after its
 * prompt, the standard, a model or the pictures changed. It asks the AI a few hundred times, so no CI runs it: CI only
 * sees that the result on file is of the judge as it is now (tests/look.test.ts). A picture already answered under the
 * same mark is not asked again, so one stopped half way goes on from there.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { lookAt } from '../judge'
import { JUDGES } from '../judges'
import { KIT, type Kind } from '../standard'
import { drawAll } from './draw'
import { examMark, keep, takenAll } from './result'
import { SCREENS } from './screens'
import { TIMES, differs, score, type Seen } from './score'

const judge = JUDGES.find(j => j.id === (process.argv[2] ?? 'claude'))
if (!judge) throw new Error(`使い方: pnpm look-exam ${JUDGES.map(j => j.id).join(' | ')}`)
const NOTES = join(KIT, '.acb-kit', 'look-exam.json')
const notes: Record<string, Kind[]> = existsSync(NOTES) ? JSON.parse(readFileSync(NOTES, 'utf8')) : {}
mkdirSync(dirname(NOTES), { recursive: true })

const pictures = await drawAll(SCREENS)
if (process.argv.includes('--pictures')) {
  for (const [id, png] of pictures) writeFileSync(join(dirname(NOTES), `exam-${id}.png`), png)
  process.exit(0)
}
const seen: Seen = {}
const jobs = SCREENS.flatMap(s => Array.from({ length: TIMES }, (_, n) => ({ id: s.id, n })))
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const key = createHash('sha256').update(`${examMark(judge)} ${job.id} ${job.n}`).digest('hex').slice(0, 16)
    if (!notes[key]) {
      const found = await lookAt(judge, pictures.get(job.id)!)
      for (const f of found) console.log(`${job.id} ${job.n + 1}: ${f.kind} — ${f.where}`)
      notes[key] = [...new Set(found.map(f => f.kind))]
      writeFileSync(NOTES, JSON.stringify(notes))
    }
    ;(seen[job.id] ??= [])[job.n] = notes[key]
  }
}))
const before = takenAll()[judge.id]
keep(judge, new Date().toISOString().slice(0, 10), seen)
const s = score(seen)
console.log([
  '', `${judge.name}（${judge.finder} / ${judge.confirmer}）の見る目の試験: ${s.fit ? '使ってよい' : '先に決めた線に届かないので使えない'}`,
  `欠点に気づいた ${s.caught.join(' / ')} 回・良い画面に何か言った ${s.flagged.join(' / ')} 回・差が偶然だけで出る割合 ${s.luck.toFixed(4)}・返されたカード 前 ${s.sentBack[0]} 後 ${s.sentBack[1]}`,
  ...(s.missed.length ? [`気づけない: ${s.missed.join('、')}`] : []), ...(s.over.length ? [`言い過ぎる: ${s.over.join('、')}`] : []),
  ...(before ? (d => [`前の試験との差: 気づいた回数 ${d.by >= 0 ? '+' : ''}${d.by}（偶然だけでも ${d.chance} 回ほど動く）`])(differs(seen, before.seen)) : []),
].join('\n'))
process.exitCode = s.fit ? 0 : 1
