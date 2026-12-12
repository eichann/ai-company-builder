// What the screen leaves out for 「使う記録」 (client/shared/record-switches.ts; design 「左レールと記録のオンオフ」 §4): only
// what the server's `show` says, やること only once 決めること takes 頼まれごと (notices are the server's alone); and the frame's
// rail drops a destination only when the member sees none of its kinds.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { recordShown, screenShows, type RecordSwitch } from '../shared/record-switches'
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

const panel = (id: string, records?: RecordSwitch[]): LeftPanel => ({ id, title: id, icon: (() => null) as unknown as LeftPanel['icon'], kind: 'list', mount: 'once-opened', render: () => null, ...(records ? { records } : {}) })
const visibleIds = (panels: LeftPanel[]) => panels.filter(p => p.visible !== false).map(p => p.id)

test('the rail: a destination goes only when none of its kinds is seen; nothing chosen = every destination', () => {
  const panels = [panel('inbox'), panel('tasks', ['tasks']), panel('contact', ['messages', 'replyRequests']), panel('meetings', ['meetings']), panel('files')]
  assert.deepEqual(visibleIds(destinationLeftTabs(panels)), ['inbox', 'tasks', 'contact', 'meetings', 'files'])
  assert.deepEqual(visibleIds(destinationLeftTabs(panels, all)), ['inbox', 'tasks', 'contact', 'meetings', 'files'])
  assert.deepEqual(visibleIds(destinationLeftTabs(panels, off('tasks', 'meetings', 'messages'))), ['inbox', 'contact', 'files'])
  assert.deepEqual(visibleIds(destinationLeftTabs(panels, off('messages', 'replyRequests'))), ['inbox', 'tasks', 'meetings', 'files'])
})
