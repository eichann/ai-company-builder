// What the screen leaves out for 「使う記録」 (client/shared/record-switches.ts; design 「左レールと記録のオンオフ」 §4): only
// what the server's `show` says, やること only once 決めること takes 頼まれごと, a 頼まれごと's notice never; and the frame's
// rail drops a destination only when the member sees none of its kinds.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { noticesShown, noticeSwitch, recordShown, screenShows, type RecordSwitch } from '../shared/record-switches'
import type { NoticesState } from '../shared/notifications-app'
import type { MyRecordSwitches } from '../../shared/types/record-switches'
import { destinationLeftTabs } from '../src/app/frames/destinationOrder'
import type { LeftPanel } from '../src/features/workspace/leftPanels'

const all = () => true
const off = (...kinds: RecordSwitch[]) => (w: RecordSwitch) => !kinds.includes(w)

test('not answered (an older server, not read yet, a kind it does not know) is shown', () => {
  assert.equal(recordShown(null, 'tasks'), true)
  assert.equal(recordShown({ switches: {} } as MyRecordSwitches, 'meetings'), true)
  assert.equal(recordShown({ switches: { meetings: { value: 'hidden', show: false, runs: true, chosen: 'hidden', companyDefault: 'on' } } } as unknown as MyRecordSwitches, 'meetings'), false)
})

test('やること off is left out only while 決めること takes 頼まれごと; the other kinds follow `show` alone', () => {
  assert.equal(screenShows(off('tasks'), false)('tasks'), true)
  assert.equal(screenShows(off('tasks'), true)('tasks'), false)
  assert.equal(screenShows(off('meetings'), false)('meetings'), false)
  assert.equal(screenShows(all, true)('tasks'), true)
})

const notice = (kind: string, recordType: string, read = false) => ({ id: `${kind}-${recordType}`, kind, recordType, recordId: 'task-aaa111', recordTitle: 't', version: 1, text: '', read, createdAt: '' })
const state = (items: ReturnType<typeof notice>[]): NoticesState => ({ available: true, myTurn: { total: 0, items: [] }, notices: { available: true, unread: items.filter(i => !i.read).length, items } as NoticesState['notices'] })

test('notices: a kind not seen goes, its unread with it; being asked and approvals always stay; nothing off = the same state', () => {
  const s = state([notice('overdue', 'task'), notice('asked', 'task'), notice('minutes_arrived', 'meeting'), notice('approval_result', 'approval', true), notice('reply_arrived', 'reply_request')])
  assert.equal(noticesShown(s, all), s)
  const shown = noticesShown(s, off('tasks', 'meetings'))
  assert.deepEqual(shown.notices.items.map(n => n.kind), ['asked', 'approval_result', 'reply_arrived'])
  assert.equal(shown.notices.unread, 2)
  assert.equal(noticeSwitch({ kind: 'asked', recordType: 'task' }), null)
  assert.equal(noticeSwitch({ kind: 'from_message', recordType: 'interaction' }), 'messages')
})

const panel = (id: string, records?: RecordSwitch[]): LeftPanel => ({ id, title: id, icon: (() => null) as unknown as LeftPanel['icon'], kind: 'list', mount: 'once-opened', render: () => null, ...(records ? { records } : {}) })
const visibleIds = (panels: LeftPanel[]) => panels.filter(p => p.visible !== false).map(p => p.id)

test('the rail: a destination goes only when none of its kinds is seen; nothing chosen = every destination', () => {
  const panels = [panel('inbox'), panel('tasks', ['tasks']), panel('contact', ['messages', 'replyRequests']), panel('meetings', ['meetings']), panel('files')]
  assert.deepEqual(visibleIds(destinationLeftTabs(panels)), ['inbox', 'tasks', 'contact', 'meetings', 'files'])
  assert.deepEqual(visibleIds(destinationLeftTabs(panels, all)), ['inbox', 'tasks', 'contact', 'meetings', 'files'])
  assert.deepEqual(visibleIds(destinationLeftTabs(panels, off('tasks', 'meetings', 'messages'))), ['inbox', 'contact', 'files'])
  assert.deepEqual(visibleIds(destinationLeftTabs(panels, off('messages', 'replyRequests'))), ['inbox', 'tasks', 'meetings', 'files'])
})
