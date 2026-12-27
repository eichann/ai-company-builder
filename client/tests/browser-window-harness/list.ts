// The Electron side of tests/browser-list-electron.test.ts. The same input for each row of a CSV
// (electron/features/browser/list-work.ts), carried through the app's real window to the last row (./rows-list.ts), on two
// pages that have nothing in common.
// Writes `<BROWSER_TEST_DIR>/result.json`: for each page what happened, or why it did not go through.
import { LIST_SUBJECTS, openRowsList, rowStates } from './rows-list'
import { dir, runScenarios, shell } from './scenarios'
import type { Sites } from './sites'

async function listScenario(sites: Sites, name: keyof typeof LIST_SUBJECTS) {
  const list = await openRowsList({ shell, sites, dir, name, subject: LIST_SUBJECTS[name] })
  const told = await list.start()
  const firsts: unknown[] = []
  let respelled: unknown = null
  let sitesAtFirstCard: number | null = null
  const end = await list.drive({ first: (v) => {
    sitesAtFirstCard ??= list.site().length
    respelled ??= v.respelled ?? null
    firsts.push(v.first!.places)
  } })
  return {
    told, firsts, respelled, sitesAtFirstCard, runs: list.runs(), words: list.words, answers: list.answers, log: list.log, phase: end?.phase ?? null, stop: end?.stop ?? null, states: rowStates(end),
    site: list.site(),
  }
}

/** The same file asked for again on another PC, which knows nothing of the first time: only the site can tell. */
async function againElsewhere(sites: Sites) {
  const csv = '品名,場所,取得額\r\n長机,会議室,"31,000"\r\n演台,事務室,"52,000"\r\n譜面台,会議室,"4,200"\r\n'
  const pc = (name: string) => openRowsList({ shell, sites, dir, name, subject: LIST_SUBJECTS.goods, csv, kept: '/rows/kept' })
  const one = await pc('first-pc')
  await one.start()
  const first = await one.drive()
  const two = await pc('other-pc')
  await two.start()
  const again = await two.drive()
  return { first: rowStates(first), stop: first?.stop ?? null, sent: one.site().length, again: { phase: again?.phase, look: again?.look, states: rowStates(again), there: Object.values(again?.states ?? {}).map(s => s.there?.line), sent: two.site().length, runs: two.runs() } }
}

runScenarios({ again: againElsewhere, goods: sites => listScenario(sites, 'goods'), seats: sites => listScenario(sites, 'seats') })
