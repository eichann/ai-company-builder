/**
 * スマホから頼む (design 2026-12-19 §3.3): the member's plain words become a 任せた仕事 **draft** — nothing runs until they
 * press ［任せる］ (`works.confirm`). The server runs no AI: the words are kept as the goal, the first line as the title.
 * The rest of the shape (a real date, the place) is the work's own parser's (`parseWorkInput`, through `works.create`).
 */
import { WORK_DONE_WHEN_MAX, WORK_GOAL_MAX, WORK_TITLE_MAX, type WorkRunPlace } from '../../../../shared/core/works'
import { isText, objectOf, operation } from './operation'

/** The first line of the words, cut to a title (the whole words stay the goal). */
export function titleOfWords(words: string): string {
  const first = words.trim().split(/\r?\n/)[0].trim()
  return first.length <= WORK_TITLE_MAX ? first : `${first.slice(0, WORK_TITLE_MAX - 1)}…`
}

const REF_RE = /^[A-Za-z0-9_-]{1,100}$/

type Input = { words: string; doneWhen: string; due: unknown; place: unknown; ref: string }

export default operation<Input>({
  name: 'works.request',
  kind: 'declared-action',
  surfaces: ['phone'],
  input: raw => {
    const o = objectOf(raw, ['words', 'doneWhen', 'due', 'place', 'ref'])
    if (!o || !isText(o.words, WORK_GOAL_MAX) || !isText(o.doneWhen, WORK_DONE_WHEN_MAX) || typeof o.ref !== 'string' || !REF_RE.test(o.ref)) return null
    return { words: o.words.trim(), doneWhen: o.doneWhen.trim(), due: o.due ?? null, place: o.place ?? 'auto', ref: o.ref }
  },
  run: (tools, input) => tools.works.create(tools.member, {
    title: titleOfWords(input.words), goal: input.words, inputs: [], doneWhen: input.doneWhen, due: input.due, checker: null,
    place: input.place as WorkRunPlace, kind: 'company', source: 'phone', conversationId: null, ref: input.ref, confirm: false,
  }),
})
