// What the screen leaves out for 「画面に出す物」 (client/shared/record-switches.ts; design 「左レールと記録のオンオフ」 §4): only
// what the server's `show` says, やること only once 決めること takes 頼まれごと (notices are the server's alone). Which destination
// goes is decided where each is made (AppShell, the inbox and minutes slots; tests/ui/rail-and-switches.spec.ts), never by
// the frame, which only orders them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { recordShown, screenShows, type RecordSwitch } from '../shared/record-switches'
import type { MyRecordSwitches } from '../../shared/types/record-switches'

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
