// The Electron side of tests/browser-sample-through-electron.test.ts: how far the sample goes through the app's real window
// (./sample-stages.ts says what is expected of each stage; ./sample-ways.ts what is done and looked at). Two subjects go
// whole; what may happen on the way happens to one of them. Every scenario has a window, files and a list of its own.
import { LIST_SUBJECTS, openRowsList, type ListSubject } from './rows-list'
import { SAMPLE_WAYS, throughAndAgain, type SampleList } from './sample-ways'
import { dir, runScenarios, shell } from './scenarios'
import type { Sites } from './sites'

const MARKER = 'rows-account'
const rowsOf = (subject: ListSubject) => subject.csv.trim().split('\r\n').length - 1
/** The goods with every number as the site writes it: no row is entered twice for that. */
const PLAIN: ListSubject = { ...LIST_SUBJECTS.goods, csv: LIST_SUBJECTS.goods.csv.replace(/"([\d,]+)"/g, (_, n: string) => n.replace(/,/g, '')) }

async function open(sites: Sites, name: string, subject: ListSubject, readBack?: string): Promise<SampleList> {
  Object.assign(sites.rowsWay, { account: 'acct-1', signedOut: false, cut: null, signOutIn: 0, shows: null })
  const list = await openRowsList({ shell, sites, dir, subject, name: `sample-${name}`, marker: MARKER, ...(readBack ? { readBack } : {}) })
  return {
    ...list,
    site: () => list.site().map(({ body }) => {
      const sent = body.startsWith('{') ? JSON.parse(body) as Record<string, string> : Object.fromEntries(new URLSearchParams(body))
      return Object.keys(subject.bind).map(k => sent[k]).join('|')
    }),
    presses: () => list.log.filter(l => l === 'press').length,
    cutAt(row, saved) { sites.rowsWay.cut = { in: row, saved } },
    signOutAfter(row) { sites.rowsWay.signOutIn = row },
    showsAfter(afterMs, never) { sites.rowsWay.shows = { afterMs, taken: [], ...(never ? { never } : {}) } },
    signIn(as) { Object.assign(sites.rowsWay, { signedOut: false, ...(as === 'other' ? { account: 'acct-2' } : {}) }) },
  }
}

runScenarios({
  ...Object.fromEntries((['goods', 'seats'] as const).map(name => [name, async (sites: Sites) => {
    const subject = LIST_SUBJECTS[name]
    // Another PC once: what is missing for it is not in the page.
    return throughAndAgain(await open(sites, name, subject), { rows: rowsOf(subject), respelled: 1 }, name === 'goods')
  }])),
  ...Object.fromEntries(Object.entries(SAMPLE_WAYS).map(([id, way]) => [id, async (sites: Sites) => id === '9' ? way(await open(sites, 'way-9', LIST_SUBJECTS.seats, '/rows/seats/{created}'), rowsOf(LIST_SUBJECTS.seats)) : way(await open(sites, `way-${id}`, PLAIN), rowsOf(PLAIN))])),
})
