// The member's 今日のフォルダ setting on this PC (todayFolderSetting.ts) with the pure candidates (client/shared/today-folder.ts):
// changing the shape twice in one company day keeps the first shape's folder among today's candidates.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const store = new Map<string, string>()
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
  },
})

test('A → B → C on one day through the setting: A and B stay candidates; the next day only the presets do', async () => {
  const { todayFolderSetting } = await import('./todayFolderSetting')
  const { shapesReplacedOn, todayFolderCandidates, todayFolderDay } = await import('../../../shared/today-folder')
  const at = Date.parse('2026-12-07T01:00:00Z')
  todayFolderSetting.setShape('co', 'A/{年}{月}{日}', at)
  todayFolderSetting.setShape('co', 'B/{年}{月}{日}', at + 60_000)
  todayFolderSetting.setShape('co', 'C/{年}{月}{日}', at + 120_000)
  const candidates = (now: number) => todayFolderCandidates('営業', now, {
    shape: todayFolderSetting.getShape('co'),
    replacedToday: shapesReplacedOn(todayFolderSetting.getReplacedShapes('co'), todayFolderDay(now)),
  })
  const today = candidates(at + 180_000)
  for (const folder of ['営業/.personal/A/20261207', '営業/.personal/B/20261207', '営業/.personal/C/20261207']) assert.ok(today.includes(folder), folder)
  const tomorrow = candidates(at + 24 * 3600_000)
  assert.ok(!tomorrow.some(f => f.includes('/A/') || f.includes('/B/')))
})
