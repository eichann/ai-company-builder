// 設定 → AI に任せること: which department's 自分だけのフォルダ (.personal) holds 今日のフォルダ, and how the days
// are split into folders (「フォルダの分け方」), on this PC (client/shared/today-folder.ts). The screen (AppShell)
// gives the departments and saves the choices.
import { useRef, useState } from 'react'
import { CalendarBlank, TreeStructure } from '@phosphor-icons/react'
import { Button, Card } from '../../../shared/ui/primitives'
import {
  checkTodayFolderShape, DEFAULT_TODAY_FOLDER_SHAPE, MAX_TODAY_FOLDER_SHAPE_CHARS, PERSONAL_FOLDER, TODAY_FOLDER_PRESETS, todayFolderPath,
} from '../../../../shared/today-folder'

export interface TodayFolderSettingProps {
  /** Departments downloaded on this PC, in the tabs' order. */
  choices: Array<{ id: string; name: string }>
  /** The member's choice; null = おまかせ. */
  chosenId: string | null
  /** What おまかせ uses now (the first 所属 department downloaded here); null = none. */
  defaultName: string | null
  /** The member chose a department that is not downloaded now (おまかせ is used meanwhile). */
  chosenMissingName: string | null
  /** Today's folder as it is now (company path), to show where it is. */
  folderNow: string | null
  onChoose: (departmentId: string | null) => void
  /** The department folder that holds it now (for the shape's preview); null = none. */
  departmentFolder: string | null
  /** The member's shape; null = the standard. */
  shape: string | null
  /** Saves the shape (null = the standard); throws when it cannot be saved. */
  onChooseShape: (shape: string | null) => void
  /** Today's folder in the member's shape while today keeps an existing folder of another shape. */
  waitingFolder: string | null
}

const CUSTOM = 'custom'
const TOKEN_BUTTONS = ['年', '月', '日'] as const
const presetOf = (shape: string | null) => TODAY_FOLDER_PRESETS.find(p => p.shape === (shape ?? DEFAULT_TODAY_FOLDER_SHAPE)) ?? null
// What an option shows: the days' part of today's folder (the presets share `inbox/日付別/`), and its note.
const PRESET_BASE = 'inbox/日付別/'

const SELECT = 'h-8 max-w-[16rem] rounded-control border border-zinc-200 bg-white px-2 text-body text-zinc-900 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100'

export function TodayFolderSetting({ choices, chosenId, defaultName, chosenMissingName, folderNow, onChoose, departmentFolder, shape, onChooseShape, waitingFolder }: TodayFolderSettingProps) {
  const [error, setError] = useState<string | null>(null)
  const choose = (value: string) => {
    try { onChoose(value || null); setError(null) } catch { setError('保存できませんでした。もう一度お試しください') }
  }
  const saved = presetOf(shape)
  // 自分で書く: a draft with its preview; 「この形にする」 applies it (half-typed shapes are never used).
  const [draft, setDraft] = useState<string | null>(saved ? null : shape)
  const input = useRef<HTMLInputElement>(null)
  const saveShape = (value: string | null) => {
    try { onChooseShape(value); setError(null); return true } catch { setError('保存できませんでした。もう一度お試しください'); return false }
  }
  const pickShape = (value: string) => {
    if (value === CUSTOM) { setDraft(shape ?? DEFAULT_TODAY_FOLDER_SHAPE); return }
    setDraft(null)
    saveShape(value === DEFAULT_TODAY_FOLDER_SHAPE ? null : value)
  }
  const insertToken = (token: string) => {
    const el = input.current
    const text = draft ?? ''
    const at = el?.selectionStart ?? text.length
    const end = el?.selectionEnd ?? at
    const next = `${text.slice(0, at)}{${token}}${text.slice(end)}`.slice(0, MAX_TODAY_FOLDER_SHAPE_CHARS)
    setDraft(next)
    requestAnimationFrame(() => { el?.focus(); const caret = at + token.length + 2; el?.setSelectionRange(caret, caret) })
  }
  const check = draft === null ? null : checkTodayFolderShape(draft)
  const now = Date.now()
  const example = (value: string) => todayFolderPath(departmentFolder ?? '部署', now, { shape: value })
  return (
    <div data-today-folder-setting><Card className="p-5">
      <div className="flex items-start gap-4">
        <CalendarBlank size={18} className="mt-0.5 shrink-0 text-indigo-500" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-body font-medium">今日のフォルダ</p>
          <p className="mt-0.5 text-small leading-relaxed text-zinc-500 dark:text-zinc-400">
            日付ごとのメモの置き場所です。あなたの Mac だけにあり、同期されません。ファイルの欄の「今日のフォルダを開く」と、あなただけのやることの「＋新しいファイル」がここを使います。
          </p>
          {folderNow && <p className="mt-1 truncate font-mono text-small text-zinc-500 dark:text-zinc-400" title={folderNow}>{folderNow}/</p>}
          {chosenMissingName && <p className="mt-1 text-small text-amber-700 dark:text-amber-300">「{chosenMissingName}」はこのPCにダウンロードしていないため、{defaultName ? `「${defaultName}」を使っています。` : '今日のフォルダを作れません。'}</p>}
          {!defaultName && choices.length === 0 && <p className="mt-1 text-small text-amber-700 dark:text-amber-300">ダウンロードしている部署がありません。</p>}
          {error && <p role="alert" className="mt-1 text-small text-red-600 dark:text-red-400">{error}</p>}
        </div>
        <label className="shrink-0">
          <span className="sr-only">今日のフォルダを置く部署</span>
          <select className={SELECT} value={chosenId && choices.some(c => c.id === chosenId) ? chosenId : ''} onChange={e => choose(e.target.value)}>
            <option value="">おまかせ{defaultName ? `（${defaultName}）` : ''}</option>
            {choices.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      </div>
      <div className="mt-4 flex items-start gap-4 border-t border-border pt-4" data-today-folder-shape>
        <TreeStructure size={18} className="mt-0.5 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-body font-medium">フォルダの分け方</p>
          <p className="mt-0.5 text-small leading-relaxed text-text-muted">
            自分だけのフォルダ（{PERSONAL_FOLDER}）の中で、日付ごとのフォルダをどう並べるかです。標準は {PERSONAL_FOLDER}/{PRESET_BASE} の下です。変えても、前の日のフォルダはそのまま残ります。
          </p>
          {waitingFolder && <p className="mt-1 text-small text-text-muted">今日のフォルダはもうあるので、今日はそこを使います。新しい分け方は明日から使います。</p>}
        </div>
        <label className="shrink-0">
          <span className="sr-only">フォルダの分け方</span>
          <select className={SELECT} value={draft !== null ? CUSTOM : saved?.shape ?? CUSTOM} onChange={e => pickShape(e.target.value)}>
            {TODAY_FOLDER_PRESETS.map(p => (
              <option key={p.shape} value={p.shape}>{example(p.shape).split(`/${PRESET_BASE}`)[1]}{p.note ? `（${p.note}）` : ''}</option>
            ))}
            <option value={CUSTOM}>自分で書く…</option>
          </select>
        </label>
      </div>
      {draft !== null && (
        <form className="mt-3 space-y-2 pl-8" data-today-folder-shape-custom
          onSubmit={e => { e.preventDefault(); if (check?.ok && saveShape(draft.normalize('NFC') === DEFAULT_TODAY_FOLDER_SHAPE ? null : draft.normalize('NFC'))) setDraft(presetOf(draft.normalize('NFC')) ? null : draft) }}>
          <div className="flex items-center gap-2">
            <span className="shrink-0 font-mono text-small text-text-muted">{PERSONAL_FOLDER}/</span>
            <input ref={input} value={draft} maxLength={MAX_TODAY_FOLDER_SHAPE_CHARS} onChange={e => setDraft(e.target.value)} aria-label="フォルダの分け方（自分で書く）"
              className="h-control min-w-0 flex-1 rounded-control border border-border-control bg-bg px-2 font-mono text-body text-text focus:border-focus-border focus:outline-none" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-small text-text-muted">日付を入れる：</span>
            {TOKEN_BUTTONS.map(t => <Button key={t} type="button" size="sm" variant="secondary" onClick={() => insertToken(t)}>{t}</Button>)}
            <span className="text-small text-text-muted">「/」でフォルダを分けます</span>
          </div>
          {check?.ok
            ? <p className="truncate font-mono text-small text-text-muted" title={example(draft)}>今日は {example(draft)}/</p>
            : <p role="alert" className="text-small text-danger-text">{check?.reason}</p>}
          <div className="flex gap-2">
            <Button type="submit" size="sm" variant="primary" disabled={!check?.ok || (draft.normalize('NFC') === (shape ?? DEFAULT_TODAY_FOLDER_SHAPE))}>この形にする</Button>
            {saved && <Button type="button" size="sm" variant="secondary" onClick={() => setDraft(null)}>やめる</Button>}
          </div>
        </form>
      )}
    </Card></div>
  )
}
