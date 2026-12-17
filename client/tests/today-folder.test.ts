// 今日のフォルダ (client/shared/today-folder.ts, tasks-ui.md "今日のフォルダ"): the path is the company's
// day under the department's `.personal/`, in the member's shape (「フォルダの分け方」); which department (the member's choice when downloaded,
// else the first 所属 one downloaded, else the first downloaded); made when missing; and what main
// accepts from the screen for the AI's instructions.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  checkTodayFolderShape, ensureTodayFolder, fileNameFromTitle, isPersonalPath, isTodayFolderPath, shapesReplacedAfter, shapesReplacedOn, TODAY_FOLDER_PRESETS,
  todayFolderCandidates, todayFolderDay, todayFolderDepartment, todayFolderPath,
} from '../shared/today-folder'

test('the standard path is <department>/.personal/inbox/日付別/YYYY/YYYY-MM/YYYY-MM-DD of the company\'s day (Japan time)', () => {
  // 2026-11-02 23:30 UTC is already 11/03 in Tokyo.
  assert.equal(todayFolderPath('コンテンツ', Date.parse('2026-11-02T23:30:00Z')), 'コンテンツ/.personal/inbox/日付別/2026/2026-11/2026-11-03')
  assert.equal(todayFolderPath('営業', Date.parse('2026-12-31T14:59:00Z')), '営業/.personal/inbox/日付別/2026/2026-12/2026-12-31')
  assert.equal(todayFolderPath('営業', Date.parse('2026-12-31T15:00:00Z')), '営業/.personal/inbox/日付別/2027/2027-01/2027-01-01')
})

test('the member\'s shape fills {年} {月} {日}; a shape that cannot be used gives the standard', () => {
  const at = Date.parse('2026-12-06T23:30:00Z')
  assert.equal(todayFolderPath('営業', at, { shape: 'メモ/{年}/{月}月/{日}日' }), '営業/.personal/メモ/2026/12月/07日')
  assert.equal(todayFolderPath('営業', at, { shape: 'inbox/日付別/{年}/{年}{月}{日}' }), '営業/.personal/inbox/日付別/2026/20261207')
  for (const bad of ['../x/{年}{月}{日}', '{年}/{月}', '/{年}{月}{日}']) {
    assert.equal(todayFolderPath('営業', at, { shape: bad }), '営業/.personal/inbox/日付別/2026/2026-12/2026-12-07', bad)
  }
})

test('a shape keeps every day its own folder inside .personal/, with names a folder can hold', () => {
  for (const p of TODAY_FOLDER_PRESETS) assert.ok(checkTodayFolderShape(p.shape).ok, p.shape)
  assert.ok(checkTodayFolderShape('{年}{月}{日}').ok)
  const refused: Array<[unknown, RegExp]> = [
    ['日記/{年}/{月}', /\{日\}/], // two days would share a folder
    ['{年}{月}{日}/{曜日}', /使えません/],
    ['{年}{月}{日}/..', /「\.」/], ['.hidden/{年}{月}{日}', /「\.」/], ['.personal/{年}{月}{日}', /「\.」/],
    ['a//{年}{月}{日}', /空のフォルダ名/], ['/{年}{月}{日}', /空のフォルダ名/], ['{年}{月}{日}/', /空のフォルダ名/],
    ['a:b/{年}{月}{日}', /使えない文字/], ['a\\b/{年}{月}{日}', /使えない文字/], [' a/{年}{月}{日}', /空白/],
    ['a/b/c/d/e/{年}{月}{日}', /段まで/],
    ['あ'.repeat(90) + '{年}{月}{日}', /長すぎ/], // 270 bytes in one folder name
    ['{年}{月}{日}{', /「\{」/], ['', /入れて/], [42, /入れて/],
  ]
  for (const [shape, reason] of refused) {
    const r = checkTodayFolderShape(shape)
    assert.ok(!r.ok && reason.test(r.reason), `${String(shape)} → ${JSON.stringify(r)}`)
  }
})

test('today\'s candidates: the member\'s shape first, then every preset, one each', () => {
  const at = Date.parse('2026-12-06T23:30:00Z')
  const list = todayFolderCandidates('営業', at, { shape: 'inbox/日付別/{年}/{年}{月}{日}' })
  assert.equal(list[0], '営業/.personal/inbox/日付別/2026/20261207')
  assert.ok(list.includes('営業/.personal/inbox/日付別/2026/2026-12/2026-12-07'))
  assert.equal(list.length, new Set(list).size)
  assert.equal(list.length, TODAY_FOLDER_PRESETS.length)
})

test('the shapes replaced today come right after the member\'s own, newest first, so a custom day is kept too', () => {
  const at = Date.parse('2026-12-06T23:30:00Z')
  const list = todayFolderCandidates('営業', at, { shape: '新/{年}{月}{日}', replacedToday: ['旧/{年}{月}{日}'] })
  assert.deepEqual(list.slice(0, 2), ['営業/.personal/新/20261207', '営業/.personal/旧/20261207'])
})

// H14 (audit 12-17): a folder made in custom shape A, then the shape changed to B and to C on the same day — A's folder
// is still found (only "the one before" was kept, so C made a second folder). A new day starts again.
test('changing the shape twice in a day still finds the folder of the first shape; the next day forgets them', () => {
  const at = Date.parse('2026-12-07T01:00:00Z')
  const day = todayFolderDay(at)
  let kept: string | null = null
  kept = JSON.stringify(shapesReplacedAfter(kept, 'A/{年}{月}{日}', day))
  kept = JSON.stringify(shapesReplacedAfter(kept, 'B/{年}{月}{日}', day))
  const list = todayFolderCandidates('営業', at, { shape: 'C/{年}{月}{日}', replacedToday: shapesReplacedOn(kept, day) })
  assert.deepEqual(list.slice(0, 3), ['営業/.personal/C/20261207', '営業/.personal/B/20261207', '営業/.personal/A/20261207'])
  // The standard replaced is kept as '' and is a candidate too; a replaced shape of yesterday is not kept.
  assert.deepEqual(shapesReplacedAfter(kept, null, day).shapes, ['A/{年}{月}{日}', 'B/{年}{月}{日}', ''])
  const tomorrow = todayFolderDay(at + 24 * 3600_000)
  assert.deepEqual(shapesReplacedOn(kept, tomorrow), [])
  assert.deepEqual(shapesReplacedAfter(kept, 'C/{年}{月}{日}', tomorrow).shapes, ['C/{年}{月}{日}'])
  assert.deepEqual(shapesReplacedOn('not json', day), [])
})

test('every shape the setting accepts gives a path main accepts, even with a long department name', () => {
  const shape = '{年}'.repeat(60) + '{月}{日}'
  assert.ok(checkTodayFolderShape(shape).ok)
  assert.ok(isTodayFolderPath(todayFolderPath('部'.repeat(60), Date.now(), { shape })))
})

const depts = [
  { id: 'sales', folder: '営業', name: '営業部' },
  { id: 'contents', folder: 'コンテンツ', name: 'コンテンツ部' },
  { id: 'hr', folder: '人事', name: '人事部' },
]
const downloaded = (...folders: string[]) => (f: string) => folders.includes(f)

test('default: the first department the member belongs to that is downloaded here', () => {
  const pick = todayFolderDepartment({ departments: depts, chosenId: null, myDepartmentIds: ['hr', 'contents'], isDownloaded: downloaded('コンテンツ', '人事') })
  assert.equal(pick.department?.id, 'contents')
  assert.equal(pick.chosen, false)
  // 所属 not downloaded here → the next one that is.
  assert.equal(todayFolderDepartment({ departments: depts, chosenId: null, myDepartmentIds: ['contents', 'hr'], isDownloaded: downloaded('人事') }).department?.id, 'hr')
  // No 所属 here, or not known (offline) → the first downloaded department.
  assert.equal(todayFolderDepartment({ departments: depts, chosenId: null, myDepartmentIds: [], isDownloaded: downloaded('人事', 'コンテンツ') }).department?.id, 'contents')
  assert.equal(todayFolderDepartment({ departments: depts, chosenId: null, myDepartmentIds: null, isDownloaded: downloaded('人事') }).department?.id, 'hr')
  assert.equal(todayFolderDepartment({ departments: depts, chosenId: null, myDepartmentIds: ['sales'], isDownloaded: downloaded() }).department, null)
})

test('the member\'s choice wins while it is downloaded; otherwise the default is used and the choice is reported missing', () => {
  const chosen = todayFolderDepartment({ departments: depts, chosenId: 'hr', myDepartmentIds: ['sales'], isDownloaded: downloaded('営業', '人事') })
  assert.deepEqual([chosen.department?.id, chosen.chosen, chosen.chosenMissing], ['hr', true, null])
  const missing = todayFolderDepartment({ departments: depts, chosenId: 'hr', myDepartmentIds: ['sales'], isDownloaded: downloaded('営業') })
  assert.deepEqual([missing.department?.id, missing.chosen, missing.chosenMissing?.id], ['sales', false, 'hr'])
  // A department deleted since: the default, nothing reported.
  assert.equal(todayFolderDepartment({ departments: depts, chosenId: 'gone', myDepartmentIds: ['sales'], isDownloaded: downloaded('営業') }).chosenMissing, null)
})

test('today\'s folder is made when missing, left as it is when there, and a failure answers null', async () => {
  const made: string[] = []
  const fs = (present: boolean, ok = true) => ({
    exists: async () => present,
    createDirectory: async (p: string) => { made.push(p); return ok },
  })
  assert.equal(await ensureTodayFolder('/c', '営業/.personal/inbox/日付別/2026/2026-11/2026-11-03', fs(false)), '/c/営業/.personal/inbox/日付別/2026/2026-11/2026-11-03')
  assert.deepEqual(made, ['/c/営業/.personal/inbox/日付別/2026/2026-11/2026-11-03'])
  assert.equal(await ensureTodayFolder('/c', '営業/.personal/inbox/日付別/2026/2026-11/2026-11-03', fs(true)), '/c/営業/.personal/inbox/日付別/2026/2026-11/2026-11-03')
  assert.equal(made.length, 1)
  assert.equal(await ensureTodayFolder('/c', 'x/.personal/inbox/日付別/2026/20261103', fs(false, false)), null)
  assert.equal(await ensureTodayFolder('/c', 'x', { exists: async () => { throw new Error('gone') }, createDirectory: async () => true }), null)
})

test('main accepts only a folder inside a department\'s .personal/ for the AI\'s instructions', () => {
  for (const ok of ['コンテンツ/.personal/inbox/日付別/2026/20261103', 'コンテンツ/.personal/inbox/日付別/2026/2026-11/2026-11-03', '営業/.personal/メモ/2026-11-03']) {
    assert.ok(isTodayFolderPath(ok), ok)
  }
  for (const bad of ['コンテンツ', '営業/.personal', '../x/.personal/2026', '.claude/.personal/2026', 'a/b/.personal/2026', '営業/.Personal/2026',
    '営業/.personal/../x', '営業/.personal/.claude/x', '営業/.personal//x', '営業/.personal/a/b/c/d/e/f', '営業/.personal/a:b',
    '営業/.personal/' + 'あ'.repeat(90), '営業/.personal/x'.normalize('NFD') + 'が'.normalize('NFD'), 42, null]) {
    assert.equal(isTodayFolderPath(bad), false, String(bad))
  }
})

test('a .personal folder at any depth, A–Z folded; a file named .personal is not one', () => {
  assert.ok(isPersonalPath('営業/.personal/inbox/a.md'))
  assert.ok(isPersonalPath('.Personal/a.md'))
  assert.ok(isPersonalPath('a/b/.PERSONAL/c/d.md'))
  assert.equal(isPersonalPath('営業/personal/a.md'), false)
  assert.equal(isPersonalPath('営業/.personal'), false)
})

test('the name offered from a task title has no characters a name cannot hold', () => {
  assert.equal(fileNameFromTitle('A社 見積書を 150万円 で作り直す'), 'A社 見積書を 150万円 で作り直す.md')
  assert.equal(fileNameFromTitle('見積/請求: 確認?'), '見積 請求 確認.md')
  assert.equal(fileNameFromTitle('   '), 'メモ.md')
})
