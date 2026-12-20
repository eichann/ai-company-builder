/**
 * `works.request` (スマホから頼む, design 2026-12-19 §3.3): the member's plain words become a 任せた仕事 **draft** — nothing
 * runs until they press ［任せる］ (`works.confirm`). The server runs no AI: the words are the goal, their first line the
 * title. The rest of the shape (a real date, the place) is the work's own parser's. `ref`: sent twice, one draft.
 */
import { z } from 'zod'
import { WORK_DONE_WHEN_MAX, WORK_GOAL_MAX, WORK_PLACES, titleOfWords } from '../../../shared/core/works'
import { operation } from './operation'

export default operation({
  name: 'works.request',
  source: 'works',
  kind: 'declared-action',
  surfaces: ['phone'],
  input: z.object({
    words: z.string().min(1).max(WORK_GOAL_MAX),
    doneWhen: z.string().min(1).max(WORK_DONE_WHEN_MAX),
    due: z.string().nullable().optional(),
    place: z.enum(WORK_PLACES).optional(),
    ref: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  }).strict(),
  output: { status: 200, shape: 'WorkView' },
  // Where it was asked from is not the operation's: the door sets it from the entrance.
  run: (tools, { words, doneWhen, due, place, ref }) => tools.draft({
    title: titleOfWords(words), goal: words.trim(), inputs: [], doneWhen: doneWhen.trim(), due: due ?? null, checker: null,
    place: place ?? 'auto', kind: 'company', ref,
  }),
})
