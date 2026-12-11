import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { LeftPanel } from '../../features/workspace/leftPanels'
import { destinationGroupOf, destinationLeftTabs } from './destinationOrder'

const panel = (id: string): LeftPanel => ({ id, title: id, icon: (() => null) as unknown as LeftPanel['icon'], kind: 'list', mount: 'once-opened', render: () => null })
const ids = (panels: LeftPanel[]) => panels.map(p => p.id)

test('the rail: とまり・受け箱 | the plugins as given | the records | ファイル・Skill・探す, whatever order they were declared in', () => {
  const declared = ['search', 'plugin-b', 'skills', 'files', 'tasks', 'meetings', 'contact', 'inbox', 'plugin-a', 'tomari', 'press'].map(panel)
  assert.deepEqual(ids(destinationLeftTabs(declared)), ['tomari', 'inbox', 'plugin-b', 'plugin-a', 'tasks', 'press', 'contact', 'meetings', 'files', 'skills', 'search'])
})

test('the groups the strip draws a line between: a plugin is in its own group, between 受け箱 and the records', () => {
  const groups = ['tomari', 'inbox', 'plugin-x', 'tasks', 'meetings', 'files', 'search'].map(destinationGroupOf)
  assert.deepEqual(groups, [0, 0, 1, 2, 2, 3, 3])
})
