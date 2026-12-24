// 「新しい〇〇にする」 (新しい画面のデモ J): the name filled in from the meeting or the 連絡, the 相手 from
// its participants, 「この会議の宿題（n）も入れる」 on at first, and similar ones offered before making
// another (［そちらにつなぐ］).
import { useState } from 'react'
import { Warning } from '@phosphor-icons/react'
import type { BundleChoice } from '../../../../shared/tasks'
import { SMALL_BUTTON } from '../../../shared/ui/RecordPage'
import { useBundleChoices, useBundleSearch } from '../hooks/useBundleChoices'
import { namePieces, similarBundles } from '../similarBundles'
import { chosenBundlePlace, mayMakePrivateBundle, type BundlePlace, type NewBundlePlaces } from '../model'
import { Dialog, DialogCloseButton, DialogFooter, DialogTitle } from '../../../shared/ui/Dialog'
import { Button } from '../../../shared/ui/primitives'

const FIELD = 'w-full rounded-md border border-gray-200 bg-white px-2 py-1 text-body dark:border-zinc-700 dark:bg-zinc-900'

export interface NewBundleSource {
  /** The name to start from (the meeting's or the 連絡's title) and where it came from. */
  title: string
  titleNote: string
  /** The 相手 it gets, when known (the meeting's 相手). */
  counterpart: { id: string; title: string } | null
  /** The meeting's 宿題 (tasks made from it) that can be put into the new one. */
  homework: number
}

export type { NewBundlePlaces } from '../model'

// The select's values: a department's folder, 全社 (only a company without departments has it), or nothing chosen yet.
const WHOLE_COMPANY = '/'
const valueOf = (folder: string | null) => folder ?? WHOLE_COMPANY

export function NewBundleDialog({ companyId, word, source, places, privateRights, onCreate, onPick, onClose }: {
  companyId: string
  word: string
  source: NewBundleSource
  /** 「〇〇部の案件」 and ［変える］; absent = the department on screen, as the caller decides. */
  places?: NewBundlePlaces
  /**
   * 「公開（〇〇部の案件を見られる人みんな）」 (never 「会社のみんな」: a business plugin may have narrowed who sees them)／「非公開（参加者だけ）」: the member's private-folder rights (undefined while read,
   * null = not known). Absent = no choice offered.
   */
  privateRights?: { role: string; managedDepartmentIds: readonly string[] } | null
  /** null = made and linked; else the reason in words. `place`: the department chosen (with `places`). */
  onCreate: (title: string, withHomework: boolean, place: BundlePlace | null, isPrivate: boolean) => Promise<string | null>
  /** ［そちらにつなぐ］: link the similar one instead. */
  onPick: (bundle: BundleChoice) => Promise<string | null>
  onClose: () => void
}) {
  const choices = useBundleChoices(companyId)
  const [title, setTitle] = useState(source.title)
  const search = useBundleSearch(companyId, namePieces(title).slice(0, 5))
  const [withHomework, setWithHomework] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // What the member chose (undefined = not yet): until then the default from 所属, which may arrive after the dialog opened.
  const [folder, setFolder] = useState<string | null | undefined>(undefined)
  const [changing, setChanging] = useState(false)
  // The pick, else the default, else the one place there is (a company with no department: 全社 alone).
  const place = places ? chosenBundlePlace(places, folder) ?? null : null
  // No default (they belong nowhere, or 所属 could not be read): the member chooses; never 全社 by itself.
  const asksPlace = !!places && !place && !places.waiting
  const [wantsPrivate, setWantsPrivate] = useState(false)
  const kindWord = place?.kind?.name ?? word
  // Offered wherever the department can be chosen (the window of a task, a meeting or a 来た連絡).
  const offersPrivate = places !== undefined
  const privateAllowed = !!place && !!privateRights && mayMakePrivateBundle(place, privateRights)
  const isPrivate = wantsPrivate && privateAllowed
  const similar = choices?.success ? similarBundles(title, [...choices.bundles, ...search.bundles.filter(f => !choices.bundles.some(b => b.id === f.id))]) : []
  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true)
    const failure = await fn()
    setBusy(false)
    if (failure) setError(failure)
    else onClose()
  }
  return (
    <Dialog onClose={onClose} label={`新しい${word}にする`} size="md" className="text-body">
        <div className="flex items-center gap-2"><DialogTitle className="flex-1">新しい{word}にする</DialogTitle>
          <DialogCloseButton onClick={onClose} /></div>
        <div className="mt-3 space-y-3">
          {similar.length > 0 && (
            <div role="group" aria-label={`似た${word}`} className="space-y-1 rounded-control bg-amber-500/[0.08] px-2.5 py-2 text-small">
              <p className="flex items-center gap-1.5"><Warning size={13} weight="fill" className="shrink-0 text-amber-500" />似た{word}があります。新しく作らずに、そちらにつなぐこともできます。</p>
              {similar.map(b => (
                <div key={b.id} className="flex items-center gap-2 pl-5">
                  <span className="min-w-0 flex-1 truncate">「{b.title}」</span>
                  <button type="button" disabled={busy} onClick={() => void run(() => onPick(b))} className={SMALL_BUTTON}>そちらにつなぐ</button>
                </div>
              ))}
            </div>
          )}
          <label className="block text-small"><span className="text-gray-500">名前</span>
            <input aria-label="名前" value={title} onChange={e => setTitle(e.target.value)} className={FIELD} />
            <span className="text-caption font-normal text-gray-400">{source.titleNote}</span></label>
          {places?.waiting && !place && <p className="text-small text-text-muted">あなたの部署を確かめています…</p>}
          {(place || asksPlace) && (
            <div className="text-small"><span className="text-gray-500">どこの{word}</span>
              {changing || !place
                ? <select aria-label="部署" value={place ? valueOf(place.folder) : ''} onChange={e => { if (e.target.value) { setFolder(e.target.value === WHOLE_COMPANY ? null : e.target.value); setChanging(false) } }} className={FIELD}>
                  {!place && <option value="">選んでください</option>}
                  {places!.choices.map(c => <option key={valueOf(c.folder)} value={valueOf(c.folder)}>{c.name}の{c.kind?.name ?? word}</option>)}
                </select>
                : <p className="flex items-center gap-2 py-1 text-body">{place.name}の{place.kind?.name ?? word}
                  {places!.choices.length > 1 && <button type="button" onClick={() => setChanging(true)} className={SMALL_BUTTON}>変える</button>}</p>}
            </div>
          )}
          {offersPrivate && place && (
            <div role="radiogroup" aria-label="見られる人" className="space-y-1 text-small"><span className="text-small text-gray-500">見られる人</span>
              <label className="flex items-center gap-2"><input type="radio" name="bundle-visibility" checked={!isPrivate} onChange={() => setWantsPrivate(false)} />公開（{place.name}の{kindWord}を見られる人みんな）</label>
              <label className={`flex items-center gap-2 ${privateAllowed ? '' : 'text-gray-400'}`}>
                <input type="radio" name="bundle-visibility" checked={isPrivate} disabled={!privateAllowed} onChange={() => setWantsPrivate(true)} />非公開（参加者だけ）
              </label>
              {privateRights === undefined
                ? <p className="pl-5 text-caption font-normal text-gray-400">確かめています…</p>
                : !privateAllowed && <p className="pl-5 text-caption font-normal text-gray-500">非公開の{kindWord}は、部署の管理役か管理者に作ってもらってください</p>}
              {isPrivate && <p className="pl-5 text-caption font-normal text-gray-500">あなたと部署の管理役が参加者になります。ほかの人は、作ったあと{kindWord}の画面で足せます。</p>}
            </div>
          )}
          <div className="text-small"><span className="text-gray-500">相手</span>
            <p className="py-1 text-body">{source.counterpart?.title ?? <span className="text-gray-400">なし</span>}</p>
            {source.counterpart && <span className="text-caption font-normal text-gray-400">参加者から入れました</span>}</div>
          {source.homework > 0 && (
            <label className="flex items-center gap-2 text-small">
              <input type="checkbox" checked={withHomework} onChange={e => setWithHomework(e.target.checked)} />この会議の宿題（{source.homework}）も入れる
            </label>
          )}
          {error && <p role="alert" className="text-small text-red-600 dark:text-red-400">{error}</p>}
        </div>
        <DialogFooter>
          <Button onClick={onClose}>やめておく</Button>
          <Button variant="primary" disabled={busy || !title.trim() || (!!places && !place)} onClick={() => void run(() => onCreate(title.trim(), withHomework && source.homework > 0, place, isPrivate))}>作る</Button>
        </DialogFooter>
    </Dialog>
  )
}
