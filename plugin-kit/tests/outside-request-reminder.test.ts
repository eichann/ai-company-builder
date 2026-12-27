/**
 * The outside-request sample, from the request to its 催促, on a made-up site: the AI hands over whom it read, the card shows
 * the site's own table, one press entrusts, and the site's list then says whose turn it is and how it ended. The app's own
 * parts run (the reminder desk, the look at the site, the page's reader); the sites are HTML and the server's two answers
 * (a plan's preview, what is kept) are made up here. Two unlike works go through by their type file alone.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createReminderDesk } from '../../client/electron/features/reminders/desk'
import type { RemindersHttp } from '../../client/electron/features/reminders/api'
import type { ReminderPlan, ReminderView, ShownContent } from '../../client/electron/features/reminders/plan'
import { standingOf } from '../../client/electron/features/browser/reminder-looks'
import { createSeenOnSite } from '../../client/electron/features/browser/seen'
import { createConfirmedPlaces } from '../../client/electron/features/browser/seen-confirmed'
import type { BrowserLookWhy } from '../../client/shared/browser-look'
import { pointPage } from '../../client/shared/browser-point'
import { readHtml } from '../../client/tests/site-page'
import { reminderContentProblem, renderedReminders } from '../../shared/core/entrusted-reminders'
import { parseTypeFile } from '../../shared/core/record-types'
import { GOODS, facilityApply } from './fixtures/facility-apply'

const root = mkdtempSync(join(tmpdir(), 'acb-outside-reminder-'))
after(() => rmSync(root, { recursive: true, force: true }))
const NAMES: Record<string, string> = { me: '佐藤 花子', a: '田中 一郎', b: '鈴木 次郎' }
const NOW = Date.parse('2026-12-14T01:00:00Z')
const NUMBER = 'R-0021'

const table = (...rows: string[][]) => `<table>${rows.map((r, i) => `<tr>${r.map(c => (i === 0 ? `<th>${c}</th>` : `<td>${c}</td>`)).join('')}</tr>`).join('')}</table>`
/** The made-up sites: the page a request is sent from, and the list it stands in. */
const WORKS = [
  {
    name: '備品の購入申請', work: GOODS, list: '/requests', words: { waiting: '承認待ち', approved: '承認済み', returned: '差し戻し' }, names: true,
    form: `<h1>備品を申請する</h1>${table(['段階', '承認者'], ['1次承認', '田中 一郎'], ['2次承認', '鈴木 次郎'])}`,
    page: (state: string, step: string, who: string) => table(['受付番号', '品名', '状態', '現在の段階', '現在の承認者'], ['R-0020', '机', '承認済み', '', ''], [NUMBER, '椅子', state, step, who]),
  },
  {
    name: '施設の利用申込み', work: facilityApply(root), list: '/entries', words: { waiting: '審査しています', approved: '利用できます', returned: '直してください' }, names: false,
    form: `<h1>申込み</h1>${table(['係', '確かめる人'], ['1次承認', '田中 一郎'], ['2次承認', '鈴木 次郎'])}`,
    page: (state: string, step: string) => table(['申込番号', 'いまの係', '受付の様子'], [NUMBER, step, state], ['R-0099', '1次承認', '審査しています']),
  },
] as const

function world({ work, list }: typeof WORKS[number]) {
  const parsed = parseTypeFile(work.type, readFileSync(join(work.dir, 'types', `${work.type}.md`), 'utf8'))
  assert.ok(parsed.ok, JSON.stringify(parsed))
  const definition = parsed.definition
  const record = { id: 'r1', type: work.type, state: 'confirming', version: 1, fields: { assignee: 'me' } as Record<string, unknown> }
  const kept: ReminderView[] = []
  const shown = (p: ReminderPlan): ShownContent => ({ ...p, timeZone: 'Asia/Tokyo', people: [...new Set(p.steps.flatMap(s => s.people.flatMap(x => x.member ?? [])))].map(member => ({ member, name: NAMES[member] })) })
  const whole = (p: ReminderPlan) => ({ ...shown(p), people: shown(p).people.map(x => ({ ...x, destination: 'x' })), watched: {} })
  const http = {
    preview: async (_c: string, p: ReminderPlan) => {
      const say = reminderContentProblem(whole(p), NOW)
      return say ? { ok: false, code: 'REMINDER_BAD_PLAN', say } : { ok: true, value: { hash: JSON.stringify(p), content: shown(p), rendered: renderedReminders(whole(p)) } }
    },
    entrust: async (_c: string, { plan }: { plan: ReminderPlan }) => {
      const view = { id: 'e1', recordId: plan.recordId, subject: null, content: shown(plan), people: [], rounds: [], lastLookAt: null, endedAt: null, endReason: null, endSaid: null } as ReminderView
      kept.push(view)
      return { ok: true, value: view }
    },
    list: async () => ({ ok: true, value: kept.map(v => ({ ...v })) }),
    subject: async (_c: string, _id: string, subject: string) => { Object.assign(kept[0], { subject }); return { ok: true, value: { ...kept[0] } } },
    stop: async () => assert.fail('nothing is stopped here'),
    record: async () => record, types: async () => [{ definition }],
    members: async () => Object.entries(NAMES).map(([id, name]) => ({ id, name })), holidays: async () => [],
  } as unknown as RemindersHttp
  const desk = createReminderDesk({ http, userId: () => 'me', service: { name: '連絡ツール', offered: async () => true, allow: async () => null }, changed: () => {}, now: () => NOW })

  let html = '', word = ''
  const places = mkdtempSync(join(root, 'places-'))
  const seen = createSeenOnSite<BrowserLookWhy>({
    confirmed: createConfirmedPlaces(() => places, () => ({ folder: 'me', userId: 'me' })), agent: () => 'some-agent', now: () => NOW, capture: () => () => true,
    records: { openTurn: async (_c: string, o: { scope: string }) => ({
      scope: o.scope, close: async () => {},
      call: async (method: string, path: string, body?: { args: Record<string, unknown> }) => {
        if (path === '/types') return { types: [{ definition }] }
        if (path.endsWith('/history')) return { entries: [] }
        if (method === 'POST') { assert.ok(path.endsWith(`/actions/${definition.fields.site_state.seenOnSite!.action}`)); Object.assign(record.fields, body!.args); record.version++ }
        return { record: structuredClone(record), links: [] }
      },
    }) } as never,
    look: async ask => {
      assert.equal(ask.path, list)
      const page = pointPage(readHtml(html)!), line = page.lines.findIndex(l => l.text.includes(NUMBER))
      return { kind: 'read', ...ask.read(JSON.stringify({ answers: [{ item: 1, line: line + 1, words: word }] }), page)!, pictures: [] }
    },
  })
  /** Looks at the list as it is now, the AI pointing at `says` in the thing's row; the first time in a place a person presses once. */
  const look = async (says: string, page: string) => {
    html = page
    word = says
    const r = await seen.look({ companyId: 'c1', recordId: 'r1', waitsBy: 'number', person: true })
    return standingOf(r.kind === 'to-confirm' ? await seen.keep('c1', r.id) as never : r)
  }
  return { definition, record, kept, desk, look }
}

for (const w of WORKS) {
  test(`${w.name}: 申請のカードに催促が出て、1回の押しで任せられ、番号が入ると、サイトの一覧からだれの番かと終わりが分かる`, async () => {
    const { record, kept, desk, look } = world(w)
    // What the AI read is only the start: the site's own table, right before it is sent, stands in its place.
    const run = await desk.prepare('c1', { record: 'r1', title: '見本の申請', texts: null, writtenFrom: [], steps: [{ number: null, name: '承認', asks: 'all', people: [{ seenAs: '鈴木 次郎' }] }] })
    assert.ok(run && !('refused' in run), JSON.stringify(run))
    await run.page(readHtml(w.form), 1)
    const card = run.card()
    assert.ok(card?.is === 'offer')
    assert.deepEqual(card.offer.steps.map(s => [s.name, s.people.map(p => p.name)]), [['1次承認', ['田中 一郎']], ['2次承認', ['鈴木 次郎']]])
    assert.deepEqual([card.offer.on, card.offer.notSeen, card.offer.warnings], [true, undefined, []])
    assert.equal(kept.length, 0, 'nothing is entrusted before the press')
    assert.equal(await run.press({ hash: card.offer.hash }), null)
    assert.equal((await desk.list('c1'))?.[0].subject, null, 'no number yet: it lies still')

    Object.assign(record, { state: 'applied' })
    Object.assign(record.fields, { number: NUMBER })
    assert.equal((await desk.list('c1'))?.[0].subject, NUMBER)
    assert.deepEqual(await look(w.words.waiting, w.page(w.words.waiting, '2次承認', '鈴木 次郎')), {
      number: NUMBER, standing: { is: 'waiting', turn: { is: 'read', now: [{ number: null, step: '2次承認', people: w.names ? ['鈴木 次郎'] : null }], route: null } },
    })
    assert.equal(record.fields.site_state, 'waiting')
    assert.deepEqual((await look(w.words.approved, w.page(w.words.approved, '', ''))).standing, { is: 'done' })
    assert.deepEqual((await look(w.words.returned, w.page(w.words.returned, '', ''))).standing, { is: 'cannot_go_on' })
    // The request's own state is moved by a person, never by what the site shows.
    assert.equal(record.state, 'applied')
  })

  test(`${w.name}: 差し戻されて出し直す時も、番号が空になっているので、次の申請に催促を付けられる`, async () => {
    const { definition, record, desk } = world(w)
    const ask = { record: 'r1', title: '見本の申請', texts: null, writtenFrom: [], steps: [{ number: null, name: '1次承認', asks: 'all' as const, people: [{ seenAs: '田中 一郎' }] }] }
    record.fields.number = NUMBER
    const before = await desk.prepare('c1', ask)
    assert.ok(before && 'refused' in before)
    assert.deepEqual(Object.keys(definition.actions.fix_again.args), ['numbers_before', 'number'])
    record.fields.number = ''
    const again = await desk.prepare('c1', ask)
    assert.ok(again && !('refused' in again))
  })
}
