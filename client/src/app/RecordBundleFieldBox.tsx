// A meeting's or a 来た連絡's 案件・プロジェクト field on the record card (新しい画面のデモ J): the tasks
// feature's field, chooser and 「新しい〇〇にする」 window, composed here because the records feature
// does not import tasks. A meeting is linked through the minutes route (so its 案件's step follows,
// minutes.md); anything else through the record links. A meeting is seen by its attendees only, so
// linking it says first who will see part of it (design §2/§5): one chosen or made here links only on
// ［つなぐ］. While a meeting has none, the same field asks 「どの〇〇の会議ですか？」 (useMeetingQuestion.ts;
// the server decides whether it may), with who will see part of it beside its ［はい］.
import { useRef, useState } from 'react'
import type { BundleKind } from '../../../shared/types/records'
import type { BundleFieldContext } from '../features/records/components/RecordCard'
import { BundleField } from '../features/tasks/components/BundleField'
import { createBundle, createPrivateBundleFolder, linkMeetingBundle, setRecordLink } from '../features/tasks/api'
import type { NewBundlePlaces } from '../features/tasks/components/NewBundleDialog'
import { privateBundleFolderNames, type BundlePlace } from '../features/tasks/model'
import { scrolledDown } from '../shared/lib/scrollParent'
import { LinkAndSend } from './LinkAndSend'
import { NextToConfirm, type NextToConfirmSource } from './NextToConfirm'
import { useLinkAndSend } from './useLinkAndSend'
import { useMeetingLinkConfirm } from './useMeetingLinkConfirm'
import { useMeetingQuestion } from './useMeetingQuestion'

export function RecordBundleFieldBox({ companyId, ctx, kind, folder, onListChanged, places, next }: {
  companyId: string; ctx: BundleFieldContext; kind: BundleKind | null; folder: string | null
  /** 「新しい〇〇にする」's departments, the member's own first (records.md "A task and its 案件・プロジェクト"). */
  places?: NewBundlePlaces
  /** The meeting's question was answered: 「どの〇〇の会議か」 leaves あなたの番. */
  onListChanged?: () => void
  /** What was prepared for the meeting and is the member's to confirm, shown once the question is answered. */
  next?: NextToConfirmSource
}) {
  const { record, version, bundle, removable, counterpart, homework, onChanged, onToPress } = ctx
  const confirm = useMeetingLinkConfirm(companyId)
  const isMeeting = record.type === 'meeting'
  const [answers, setAnswers] = useState(0)
  const answeredHere = () => setAnswers(n => n + 1)
  /** A meeting: true once the member agreed to show part of it to the 案件's people. */
  const agreed = async (b: { id: string; title: string; typeLabel?: string } | null, name: string) => !isMeeting || await confirm.agreed(b, name)
  const link = async (b: { id: string; title: string }): Promise<string | null> => {
    if (record.type === 'meeting') {
      const r = await linkMeetingBundle(companyId, record.id, b.id)
      return r.success ? null : r.error
    }
    const r = await setRecordLink(companyId, record.id, { link: 'bundle', target: b.id, expectedVersion: version }, false)
    return r.success ? null : r.error
  }
  const name = kind?.name ?? 'プロジェクト'
  const linked = (b: { title: string }) => { answeredHere(); onChanged(`「${b.title}」につなぎました`, null); onListChanged?.() }
  const question = useMeetingQuestion({ companyId, meetingId: isMeeting ? record.id : null, linkedId: bundle?.id ?? null, word: name, onLinked: linked, onDeclined: () => { answeredHere(); onListChanged?.() } })
  // One likely 〇〇 and a thanks ready to go as it is: one press for both; ［はい］ is then the quieter ［つなぐだけ］.
  // Up under the summary only while the card stands at its top: ready later, it never moves what is being read (the next
  // reading of the notices, or the card opened again, brings it up).
  const below = useRef<HTMLDivElement>(null)
  const both = useLinkAndSend({
    companyId, meetingId: record.id, target: bundle ? null : question?.only ?? null, waiting: next?.waiting ?? null, onReady: () => { if (!scrolledDown(below.current)) onToPress() }, onLinked: linked,
    onElsewhere: () => { onChanged(`ほかの人が先に${name}につないでいました`, null); onListChanged?.() },
  })
  const { yes, ...rest } = question ?? {}
  const shownQuestion = question && both.shown && yes
    ? { ...rest, text: question.text, about: both.shown.target, again: { label: 'つなぐだけ', press: yes }, pick: `違う${name}` }
    // Whether the thanks can go with it is not known yet: no ［はい］ that would part the two.
    : question && both.reading ? { ...rest, text: question.text } : question
  // The question still waits for the member (or is not read yet): what comes after it is not shown.
  const answered = answers > 0 || bundle !== null || (question !== null && !question?.none)
  const set = async (b: { id: string; title: string; typeLabel?: string }): Promise<string | null> => {
    if (!await agreed(b, name)) return null
    const failure = await link(b)
    if (!failure) linked(b)
    return failure
  }
  return (<>
    <BundleField companyId={companyId} bundle={bundle} word={kind?.name ?? 'プロジェクト'} canSet canRemove={!!removable} busy={both.busy} question={shownQuestion ?? undefined}
      onSet={set}
      onRemove={async () => {
        if (!bundle || !removable) return null
        const r = await setRecordLink(companyId, removable.source, { link: removable.link, target: removable.target, expectedVersion: removable.sourceVersion }, true)
        if (!r.success) return r.error
        onChanged(`「${bundle.title}」から外しました`, r.entryVersion ? { recordId: removable.source, version: r.entryVersion } : null)
        return null
      }}
      {...(kind ? {
        newFrom: {
          title: record.title, titleNote: record.type === 'meeting' ? '会議の名前から入れました' : '連絡の件名から入れました',
          counterpart, homework: homework.length,
        },
        ...(places ? { places } : {}),
        onCreate: async (title: string, withHomework: boolean, place: BundlePlace | null, isPrivate: boolean) => {
          const madeKind = place?.kind ?? kind
          if (!await agreed(null, madeKind.name)) return null
          let into = place ? place.folder : folder
          // 非公開（参加者だけ）: its own private folder first (records.md "Private 案件・プロジェクト").
          if (isPrivate) {
            const pf = await createPrivateBundleFolder(companyId, into ?? '', privateBundleFolderNames(title, madeKind.name))
            if ('error' in pf) return pf.error
            into = pf.path
          }
          const made = await createBundle(companyId, { type: madeKind.type, title, folder: into, counterpart: counterpart?.id ?? null })
          if (!made.success) return made.error
          const failure = await link({ id: made.recordId, title })
          if (failure) return failure
          // The meeting's 宿題 go in too, each at its own version; one that fails is left as it was.
          let moved = 0
          if (withHomework) {
            for (const t of homework) {
              const r = await setRecordLink(companyId, t.id, { link: 'bundle', target: made.recordId, expectedVersion: t.version }, false)
              if (r.success) moved++
            }
          }
          answeredHere()
          onChanged(`「${title}」を作り、つなぎました${moved > 0 ? `（宿題 ${moved}件も入れました）` : ''}`, null)
          return null
        },
      } : {})} />
    {isMeeting && <LinkAndSend companyId={companyId} both={both} />}
    {/* A press on the mail's own card settles it from there on: what the first press said of it is no longer the news. */}
    {isMeeting && next && <div ref={below} onClickCapture={() => both.setNote(null)}>
      <NextToConfirm companyId={companyId} recordId={record.id} open={answered} answers={answers} sentAbove={both.sentId} {...next} />
    </div>}
    {confirm.dialog}
  </>)
}
