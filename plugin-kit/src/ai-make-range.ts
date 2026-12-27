/**
 * `ai-make-range`: a type that says the AI may make its records (`create_who` with `ai`) is still refused when nothing
 * says who would see the record. The first plugin an AI made learnt it only by running the AI (2026-12-27), so `check`
 * names the times it is refused.
 *
 * Which times is `aiMayPlace`'s answer (shared/core/bundle-place.ts, the one the server asks), never a copy of it: this
 * only puts the situations to it and has a word for each. tests/ai-make-range.test.ts makes the same records on the
 * server's engine. A type without `create_who` may be made by the AI too: said of one a step the AI
 * starts by itself makes (`creates`), and of no other — its author claimed nothing.
 *
 * Said of a record nothing places. What places one without the AI saying so (the department on screen, the member's own
 * for a まとまり, the meeting it is made from) and a company whose mapping puts the business in several departments
 * (refused though its readers are chosen) are known only there: hence 「決まらないと」, not 「渡さないと」.
 */
import type { Finding } from './checker'
import { aiMayPlace, type AiMade, type PluginManifest, type TypeDefinition } from './contract'

/** With no department said and no parent named: the whole company would see it. */
const NOWHERE = { folder: null, personalOwner: null, members: null }

type Situation = Pick<AiMade, 'readers' | 'asked'> & { words: string }
/** The company's 「見られる人」 for the business, and whether the member asked for the record in the consultation. */
export const SITUATIONS: readonly Situation[] = [
  { readers: null, asked: true, words: '会社の管理画面で「見られる人」をまだ決めていない時（本人が頼んでも）' },
  { readers: 'some', asked: true, words: '「見られる人」を一部の人に決めた会社で、本人が相談で頼んだ時' },
  { readers: 'some', asked: false, words: '「見られる人」を一部の人に決めた会社で、手順の中や自動で始まった仕事が作る時' },
  { readers: 'everyone', asked: true, words: '「見られる人」を会社全体に決めた会社で、本人が相談で頼んだ時' },
  { readers: 'everyone', asked: false, words: '「見られる人」を会社全体に決めた会社で、手順の中や自動で始まった仕事が作る時' },
]

export const refusedTimes = (t: Pick<TypeDefinition, 'placeFollows'>): Situation[] =>
  SITUATIONS.filter(s => !aiMayPlace(NOWHERE, null, { readers: s.readers, asked: s.asked, fromRecord: t.placeFollows !== undefined }))

export function aiMakeFindings(types: Record<string, TypeDefinition>, steps: PluginManifest['steps'] = {}): Finding[] {
  const made = (type: string) => Object.entries(steps).find(([, s]) => s.start === 'ai_turn' && s.creates?.includes(type))?.[0]
  return Object.entries(types).flatMap(([name, t]): Finding[] => {
    const claimed = t.createWho?.includes('ai')
    const step = made(name)
    const times = t.storage !== 'file' && (claimed || step !== undefined) ? refusedTimes(t) : []
    if (times.length === 0) return []
    const parent = t.placeFollows === undefined ? undefined : t.links[t.placeFollows]
    const without = parent ? `つながり「${parent.label}」の相手も、置く部署も決まらないと` : '置く部署が決まらないと'
    const fix = parent
      ? `手順書に、「${parent.label}」の相手を必ず渡すと書いてください`
      : '会社で使い始める時に「見られる人」を決めてもらい、手順の中で作る物は、手順書に置く部署を渡すと書いてください'
    return [{
      rule: 'ai-make-range', severity: 'info', where: claimed ? `types/${name}.md: create_who` : `plugin.yaml: steps.${step}.creates`,
      message: `「${t.label}」は AI も作れる型ですが、${without}、次の時にサーバーが断ります（PLACE_REQUIRED）: ${times.map(s => s.words).join('／')}。${fix}`,
    }]
  })
}
