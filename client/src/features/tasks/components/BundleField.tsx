// The 案件・プロジェクト field at the head of a record (新しい画面のデモ J): linked → ［変える］［外す］,
// not linked → ［〇〇につなぐ］ (choose an unfinished one the member reads). 〇〇 is the kind's own
// name; the general word never shows.
import { lazy, Suspense, useState } from 'react'
import { MagnifyingGlass, X } from '@phosphor-icons/react'
import type { RecordViewSummary } from '../../../../shared/record-views'
import type { BundleChoice } from '../../../../shared/tasks'
import { runCommand } from '../../../shared/commands/commands'
import { MAIN_BUTTON, SMALL_BUTTON } from '../../../shared/ui/RecordPage'
import { ThingIcon } from '../../../shared/ui/ThingIcon'
import { bundleSections, foundByNameHint } from '../bundleChoices'
import { useBundleChoices, useBundleSearch } from '../hooks/useBundleChoices'
import type { NewBundlePlaces, NewBundleSource } from './NewBundleDialog'
import { privateBundleRights } from '../api'
import type { BundlePlace } from '../model'
import { Dialog } from '../../../shared/ui/Dialog'

// Read when ［新しい〇〇にする］ is pressed.
const NewBundleDialog = lazy(() => import('./NewBundleDialog').then(m => ({ default: m.NewBundleDialog })))

/** A meeting's 「どの〇〇の会議ですか？」, asked in the field while none is linked. */
export interface BundleQuestion {
  text: string
  /** The one it is about, drawn large with the chooser's button beside it and the other near ones named: another button links to it too. */
  about?: { id: string; title: string }
  /** Said under it, before any press: what ［はい］ does beyond linking (who will see part of the meeting). */
  note?: string
  /** ［はい］: the one the server suggests. null = done; else the reason in words. */
  yes?: () => Promise<string | null>
  /** In place of ［はい］, a quieter button with its own words: reading `note` again, or ［つなぐだけ］ where another button links too. */
  again?: { label: string; press: () => Promise<string | null> }
  /** The likely ones the server finds, shown first in the chooser. */
  likely?: BundleChoice[]
  /** The chooser's button, when it says something else than ［〇〇につなぐ］. */
  pick?: string
  /** ［〇〇はない］: beside the buttons, or one step further, at the end of the chooser, where one is suggested (`pick`). */
  none?: { label: string; press: () => Promise<string | null> }
}

const NO_LIKELY: BundleChoice[] = []
/** How many other near ones are named; the rest are counted (the chooser lists them). */
const NEAR_SHOWN = 2

const QUIET = 'inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-small text-gray-500 hover:bg-gray-100 hover:text-link disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-zinc-800'

export function BundleField({ companyId, bundle, word, canSet, canRemove = true, busy, onSet, onRemove, newFrom, places, onCreate, question }: {
  companyId: string
  bundle: RecordViewSummary | null
  /** The kind's name where none is linked yet (「案件」「プロジェクト」). */
  word: string
  canSet: boolean
  /** ［外す］ (absent when the link is where the record came from or a service's). */
  canRemove?: boolean
  busy: boolean
  /** null = done; else the reason in words. */
  onSet: (bundle: BundleChoice) => Promise<string | null>
  onRemove: () => Promise<string | null>
  /** 「新しい〇〇にする」 while none is linked: what the window starts from, and making it (null = done). */
  newFrom?: NewBundleSource
  /** Which department's 〇〇 it becomes (the creator's own by default) and the others to choose from. */
  places?: NewBundlePlaces
  /** `isPrivate`: 「非公開（参加者だけ）」 chosen (offered with `places`, to who may make a private folder there). */
  onCreate?: (title: string, withHomework: boolean, place: BundlePlace | null, isPrivate: boolean) => Promise<string | null>
  question?: BundleQuestion
}) {
  const [picking, setPicking] = useState(false)
  const [making, setMaking] = useState(false)
  // Read when the window opens (who may make a 非公開 one); undefined while read, null = not known.
  const [rights, setRights] = useState<{ role: string; managedDepartmentIds: string[] } | null | undefined>(undefined)
  const openMaking = () => {
    setMaking(true)
    if (places) { setRights(undefined); void privateBundleRights(companyId).then(setRights, () => setRights(null)) }
  }
  const [error, setError] = useState<string | null>(null)
  const [pressing, setPressing] = useState(false)
  if (!bundle && !canSet) return null
  const name = bundle?.typeLabel ?? word
  const asked = bundle ? undefined : question
  const press = async (run: () => Promise<string | null>) => {
    setPressing(true)
    setError(await run())
    setPressing(false)
  }
  const off = busy || pressing
  const about = asked?.about
  const near = about ? (asked.likely ?? NO_LIKELY).filter(b => b.id !== about.id) : NO_LIKELY
  const chooser = <button type="button" disabled={off} onClick={() => setPicking(true)} className={SMALL_BUTTON}>{bundle ? '変える' : asked?.pick ?? `${name}につなぐ`}</button>
  return (
    <div role="group" aria-label={asked?.text ?? name} className="rounded-control border border-gray-200 px-3 py-2 text-small dark:border-zinc-700">
      <div className="flex flex-wrap items-center gap-2">
        <ThingIcon kind="bundle" typeLabel={name} size={14} label="" />
        {!asked && <span className="text-gray-500">{name}</span>}
        {bundle
          ? <button type="button" onClick={() => runCommand('record.open', { recordId: bundle.id })} className="min-w-0 truncate font-medium text-link hover:underline">{bundle.title}</button>
          : about ? <><span className="min-w-0 break-words text-title font-strong text-text">{about.title}</span>{canSet && chooser}</>
            : asked ? <span className="min-w-0 text-text">{asked.text}</span> : <span className="text-gray-400">なし</span>}
        {canSet && (
          <span className="ml-auto flex flex-wrap items-center justify-end gap-1">
            {asked?.yes && <button type="button" disabled={off} onClick={() => void press(asked.yes!)} className={MAIN_BUTTON}>はい</button>}
            {asked?.again && <button type="button" disabled={off} onClick={() => void press(asked.again!.press)} className={SMALL_BUTTON}>{asked.again.label}</button>}
            {!about && chooser}
            {!bundle && newFrom && onCreate && <button type="button" disabled={off} onClick={openMaking} className={SMALL_BUTTON}>新しい{name}にする</button>}
            {asked?.none && !asked.pick && <button type="button" disabled={off} onClick={() => void press(asked.none!.press)} className={QUIET}>{asked.none.label}</button>}
            {bundle && canRemove && <button type="button" disabled={off} onClick={() => void onRemove().then(setError)} className={QUIET}>外す</button>}
          </span>
        )}
      </div>
      {near.length > 0 && <p className="mt-1 text-small text-text">ほかに近い{name}：{near.slice(0, NEAR_SHOWN).map(b => b.title).join('、')}{near.length > NEAR_SHOWN && ` ほか ${near.length - NEAR_SHOWN}件`}</p>}
      {asked?.note && <p className="mt-1 text-caption text-text-muted">{asked.note}</p>}
      {error && <p role="alert" className="mt-1 text-small text-red-600 dark:text-red-400">{error}</p>}
      {making && newFrom && onCreate && <Suspense fallback={null}><NewBundleDialog companyId={companyId} word={name} source={newFrom} {...(places ? { places, privateRights: rights } : {})} onCreate={onCreate} onPick={onSet} onClose={() => setMaking(false)} /></Suspense>}
      {picking && <BundlePicker companyId={companyId} word={name} current={bundle?.id ?? null} likely={asked?.likely ?? NO_LIKELY} onClose={() => setPicking(false)} onChoose={onSet} {...(asked?.pick && asked.none ? { none: asked.none } : {})} />}
    </div>
  )
}

function BundlePicker({ companyId, word, current, likely, onChoose, none: noneOfThem, onClose }: {
  companyId: string
  word: string
  current: string | null
  likely: BundleChoice[]
  onChoose: (bundle: BundleChoice) => Promise<string | null>
  none?: BundleQuestion['none']
  onClose: () => void
}) {
  const choices = useBundleChoices(companyId)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const search = useBundleSearch(companyId, [q])
  const sections = choices?.success ? bundleSections(choices.bundles, likely, q, search.bundles, word) : []
  const none = sections.every(s => s.bundles.length === 0)
  const hint = foundByNameHint(choices, q, sections[0]?.heading != null)
  const press = async (run: () => Promise<string | null>) => {
    setBusy(true)
    const failure = await run()
    setBusy(false)
    if (failure) setError(failure)
    else onClose()
  }
  return (
    <Dialog onClose={onClose} label={`${word}につなぐ`} size="sm" padded={false} className="overflow-hidden">
        <div className="flex items-center gap-2 px-3 pb-1 pt-2.5 text-body">
          <span className="flex-1 font-semibold">{word}につなぐ</span>
          <button type="button" onClick={onClose} aria-label="閉じる" className="rounded-small p-0.5 hover:bg-gray-100 dark:hover:bg-zinc-700"><X size={12} /></button>
        </div>
        <div className="flex items-center gap-1.5 border-b border-gray-100 px-3 py-1.5 dark:border-zinc-700">
          <MagnifyingGlass size={12} className="text-gray-400" />
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} aria-label={`${word}を探す`} placeholder="名前で探す" className="flex-1 bg-transparent text-small outline-none" />
        </div>
        <ul className="max-h-[280px] overflow-y-auto p-1">
          {choices === null && <li className="px-2 py-2 text-small text-gray-400">読み込んでいます</li>}
          {choices && !choices.success && <li role="alert" className="px-2 py-2 text-small text-gray-500">{choices.error}</li>}
          {choices?.success && none && !hint && <li role={search.failed ? 'alert' : undefined} className="px-2 py-2 text-small text-text-muted">{search.searching ? '探しています' : search.failed ?? '見つかりませんでした'}</li>}
          {sections.flatMap(s => [
            ...(s.heading ? [<li key={s.heading} className="px-2 pb-0.5 pt-1.5 text-caption text-text-muted">{s.heading}</li>] : []),
            ...s.bundles.map(b => (
            <li key={b.id}>
              <button type="button" disabled={busy || b.id === current} onClick={() => void press(() => onChoose(b))} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-gray-100 disabled:opacity-50 dark:hover:bg-zinc-700">
                <ThingIcon kind="bundle" typeLabel={b.typeLabel} size={13} label="" />
                <span className="min-w-0 flex-1 truncate text-small">{b.title}</span>
                <span className="text-caption font-normal text-gray-400">{b.id === current ? 'いまのもの' : b.typeLabel}</span>
              </button>
            </li>
            )),
          ])}
          {hint && <li className="px-2 py-2 text-small text-text-muted">{hint}</li>}
        </ul>
        {noneOfThem && (
          <button type="button" disabled={busy} onClick={() => void press(noneOfThem.press)}
            className="w-full border-t border-border px-3 py-1.5 text-left text-small text-text-muted hover:bg-surface-sunken disabled:opacity-disabled">
            {noneOfThem.label}
          </button>
        )}
        {error && <p role="alert" className="border-t border-gray-100 px-3 py-1.5 text-small text-red-600 dark:border-zinc-700 dark:text-red-400">{error}</p>}
    </Dialog>
  )
}
