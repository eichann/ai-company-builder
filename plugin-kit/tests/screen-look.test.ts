/** The look's notes (src/screen-look.ts): what a machine can see, told and never failed. And the kit's two ways of writing a value agree. */
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { checkFolder } from '../src/checker'
import { ACB_ONLY_DATA, ACB_ONLY_DIR } from '../src/create'
import { lookNotes, onlyAnError, redPresses } from '../src/screen-look'
import { day, yen } from '../ui-kit/blocks/index'

const press = (words: string, colour?: 'blue' | 'red') => ({ words, blue: colour === 'blue', red: colour === 'red' })

test('青いボタンが2つ・消す以外の赤・機械の形の日付と金額・状態の名前は、画面から見つけて言う', () => {
  const notes = lookNotes({ text: '希望日 2027-01-22\n金額 23100円\nいま waiting_ok', presses: [press('申請する', 'blue'), press('保存する', 'blue'), press('送る', 'red')], explained: 0, wider: 0 }, ['waiting_ok', 'ready'])
  assert.equal(notes.length, 5)
  for (const [i, said] of [/青いボタンが 2つ.*［申請する］［保存する］/, /赤です: ［送る］/, /2027-01-22/, /23100円/, /waiting_ok/].entries()) assert.match(notes[i], said)
})

test('基準どおりの画面には何も言わない（番号・消すボタンの赤・コンマのある金額）', () => {
  assert.deepEqual(lookNotes({ text: '申請する準備ができました\n23,100円\n2027年1月22日（金）\n番号 RG-2027-01-22 already', presses: [press('申請する', 'blue'), press('削除する', 'red'), press('やめる')], explained: 80, wider: 0 }, ['ready']), [])
})

test('外に出ている説明の文が多い・横にはみ出している画面は、字数と幅を言う', () => {
  const seen = { text: '', presses: [], explained: 400, wider: 120 }
  assert.match(lookNotes(seen).join('\n'), /400字[\s\S]*120px/)
})

test('エラーの文だけの画面を見分ける。ほかに何か見えるか、まだ何も言っていない画面は違う', () => {
  const refused = ['見つかりません']
  assert.equal(onlyAnError({ errors: ['うまくいきませんでした'], rest: [], filled: false }, []), 'うまくいきませんでした')
  // Put on screen in a place of its own making: known by what the bridge answered.
  assert.equal(onlyAnError({ errors: [], rest: ['見つかりません'], filled: false }, refused), '見つかりません')
  assert.equal(onlyAnError({ errors: [], rest: ['見つかりません'], filled: false }, []), null)
  assert.equal(onlyAnError({ errors: ['保存できませんでした'], rest: ['案件が3件あります'], filled: false }, []), null)
  assert.equal(onlyAnError({ errors: ['保存できませんでした'], rest: [], filled: true }, []), null)
  assert.equal(onlyAnError({ errors: [], rest: [], filled: false }, []), null)
})

test('check は、消す以外の赤いボタンを「参考」で言うだけで、止めない（組み立てた画面の書き方でも見つける）', () => {
  assert.deepEqual(redPresses("ask({ title: '送りますか？', yes: '送る', danger: true })").map(r => r.words), ['送る'])
  assert.deepEqual(redPresses('x({label:"申請する",danger:!0});y({variant:"destructive",children:"承認する"})').map(r => r.words), ['申請する', '承認する'])
  assert.deepEqual(redPresses("el('button', { class: 'acb-button', 'data-danger': true }, '送る')").map(r => r.words), ['送る'])
  assert.deepEqual(redPresses("ask({ yes: '3件を削除する', danger: true }); ask({ yes: '送る', danger: false })"), [])
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-look-'))
  try {
    const dir = join(root, 'sample-team-requests@0.1.0')
    cpSync(ACB_ONLY_DIR, dir, { recursive: true })
    const file = join(dir, 'ui', 'index.js')
    writeFileSync(file, `${readFileSync(file, 'utf8')}\nconst red = { label: '送る', danger: true }\n`)
    const found = checkFolder(dir, ACB_ONLY_DATA).findings
    assert.deepEqual(found.filter(f => f.rule === 'ui-look').map(f => f.severity), ['info'])
    assert.deepEqual(found.filter(f => f.severity !== 'info'), [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('金額と日付の書き方は、素の画面（acbUi）と React の画面（@acb/blocks）で同じ。読めない形は元のまま', () => {
  const source = readFileSync(new URL('../ui-parts/acb/card.js', import.meta.url), 'utf8')
  const window = { acbUi: { el: () => null } } as { acbUi: { el: unknown; yen: typeof yen; day: typeof day } }
  runInNewContext(source, { window, Date, Number })
  for (const [v, said] of [[23100, '23,100円'], [0, '0円'], [-1500, '-1,500円'], [12.5, '12.5'], ['30万円', '30万円'], [null, '']] as const) {
    assert.equal(yen(v), said)
    assert.equal(window.acbUi.yen(v), said)
  }
  for (const [v, said] of [['2027-01-22', '2027年1月22日（金）'], ['2028-02-29', '2028年2月29日（火）'], ['2027-02-29', '2027-02-29'], ['1月末', '1月末'], ['2027-01-22T09:00', '2027-01-22T09:00'], [null, '']] as const) {
    assert.equal(day(v), said)
    assert.equal(window.acbUi.day(v), said)
  }
})
