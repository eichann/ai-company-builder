// Over ~300 lines on purpose: the card's presses and a 案件's やること shown beside it share the card's read and reload.
import { FEATURE_OFF_DETAIL, FEATURE_OFF_NOTE } from '../../../../../shared/core/features'
import { TYPE_RETIREMENT_WORDS, type TypeRetirementReason } from '../../../../../shared/core/type-retirement'
import { lazy, Suspense, useState, type ReactNode } from 'react'
import { CircleNotch } from '@phosphor-icons/react'
import type { MakePrivateOffer, RecordCardView, RecordViewSummary, RemovableLink } from '../../../../shared/record-views'
import { CALM, ONLY_YOU, SET_ASIDE_WORDS } from '../../../../shared/thing-words'
import { bundleDoneWords, incomingNeedsReply, meetingSeenWords, type BundleAction } from '../../../../shared/record-details'
import { consultationLinks, type ConsultPress, type LinkedConsultation } from '../../../shared/ui/consultationLinks'
import { LinkedColumn, type LinkedDrop } from '../../../shared/ui/LinkedColumn'
import { LinkDropNotice } from '../../../shared/ui/LinkDropNotice'
import { useLinkDrop } from '../../../shared/hooks/useLinkDrop'
import { SeenBy } from '../../../shared/ui/ThingIcon'
import { Chip, FieldsFold, HistoryFold, RecordPage, SMALL_BUTTON } from '../../../shared/ui/RecordPage'
import { Callout } from '../../../shared/ui/primitives'
import { ProjectParticipants } from './ProjectParticipants'
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog'

/** The server's 「この変更をすると、あなたはこの記録を見られなくなります」 (record-engine refusals `WOULD_LOSE_SIGHT`). */
const LOSE_SIGHT_CODE = 'WOULD_LOSE_SIGHT'
import { actOnRecord, recordReminders, shareRecord, undoRecordChange, unlinkRecord } from '../api'
import { ShareWider } from '../../../shared/ui/ShareWider'
import { lazyPart } from '../../../shared/ui/lazyPart'
import { ownOnlyLinked, shareWithLinked, widensOnCard, type ShareFolder, type ShareTarget } from '../../../../shared/share-wider'
import { useRecordCard } from '../hooks/useRecordCard'
import { AiBand, BundleBody, type BundleTileEdit, type BundleWork } from './BundleBody'
import { BundleActions, type BundleActInput } from './BundleActions'
import { linkRows, meetingOpenRows, type NotDownloadedFolderOf } from './linkRows'
import { IncomingActions, IncomingBody, IncomingLine, MeetingLine, MeetingOutputs, MeetingSummary, OpenButton, ReplyRequestActions } from './RecordDetails'
import { RecordMarks } from './RecordRows'
import { SiteStates } from './SiteStates'
import { commandArea } from '../../../shared/commands/commands'
import { useWorkThrough } from '../../../shared/hooks/useWorkThrough'
import { orderOf, placeOf } from '../../../shared/lib/workThrough'
import { WorkThroughBar } from '../../../shared/ui/WorkThrough'
import { useDriveLinking } from '../../../shared/hooks/useDriveLinking'
import { DriveLinkAction } from '../../../shared/ui/DriveLinkAction'
import { driveFileRows } from '../../../shared/ui/driveFileRows'
import { unlinkTypedFile } from '../../../shared/ipc/drive-links'
import { droppedText, driveFilesNote, mayCarryLink } from '../../../../shared/drive-links'
import type { TaskDriveLinkOptions } from '../../../../shared/tasks'
import type { LinkedGroupExtra, LinkedRow } from '../../../shared/ui/LinkedColumn'

// Only on the records that have a request to follow.
const RecordReminders = lazyPart(() => import('../../../shared/ui/reminders/RecordReminders').then(m => m.RecordReminders))
// Read when 「非公開にする」 is pressed.
const MakePrivateDialog = lazy(() => import('./MakePrivateDialog').then(m => ({ default: m.MakePrivateDialog })))

interface Props {
  companyId: string
  rootPath: string
  /** The caller keys this component by it. */
  recordId: string
  /** Business plugins' sections for the record's type (plugin-frame.md "The four slots"), drawn by the screen. */
  renderSections?: (record: { id: string; type: string }, reload: () => void) => ReactNode
  /** A 来た連絡's thread around it and the reply draft (`app/recordSource.tsx`), drawn by the screen. */
  renderSource?: (record: RecordViewSummary) => ReactNode
  /** Read: its title and kind, for its tab in the middle. */
  onLoaded?: (record: RecordViewSummary) => void
  /** A bundle's approval request still waiting, drawn by the screen with the approval card. */
  renderApproval?: (approvalId: string) => ReactNode
  /** Consultations whose main topic is this record (this PC's), listed in 「つながっているもの」. */
  consultations?: readonly LinkedConsultation[]
  /** 「相談する」 (the latest about it, else a new one) / 「＋新しい相談」 / ［この件を相談する］ (`ConsultPress`). */
  onConsult?: (record: { id: string; title: string }, press: ConsultPress) => void
  /** A meeting's or a 来た連絡's 案件・プロジェクト field (［変える］［外す］［〇〇につなぐ］), drawn by the screen. */
  renderBundleField?: (field: BundleFieldContext) => ReactNode
  /** The not-downloaded folder holding a path (a linked folder left out on this computer is marked). */
  notDownloadedFolderOf?: NotDownloadedFolderOf
  /** A meeting's middle in its order: the card's parts with its own buttons and proposals (minutes.md "Meetings for their attendees"), drawn by the screen. */
  renderMeeting?: (record: RecordViewSummary, parts: MeetingCardParts) => ReactNode
  /**
   * The member ended it here — a 来た連絡's ［済んだ］, a 返事のお願い's ［終わりにする］ / ［もう返した］ (owner FB
   * #29), a 案件・プロジェクト's ［終える］ / ［やめる］ (owner FB #30): AppShell closes its tab in the middle and its
   * automatic consultations. Not ［取り込まない］, not ［もう一度始める］.
   */
  onEnded?: (recordId: string, undo?: () => Promise<string | null>) => void
  /**
   * 「非公開にする」 on a public 案件・プロジェクト the server offered it for (`card.makePrivate`, records.md "Making a
   * 案件・プロジェクト private"): the screen makes its private folder and asks the server to move it. null = done.
   */
  onMakePrivate?: (bundle: { id: string; title: string; version: number; word: string }, offer: MakePrivateOffer) => Promise<string | null>
  /**
   * A 案件・プロジェクト's やること shown beside it, drawn by the screen (the task card); `ended` is what that card calls when
   * the member finishes it there. Absent: a row opens the やること in a tab of its own.
   */
  renderPeek?: (taskId: string, ended: (taskId: string, undo?: () => Promise<string | null>) => void) => ReactNode
  /** The departments the member can write to, offered from the 「あなただけ」 badge of their own 案件・プロジェクト or 決めたこと. */
  shareFolders?: readonly ShareFolder[]
}

/** The card's parts the screen places around a meeting's own buttons and proposals. */
export interface MeetingCardParts {
  summary: ReactNode
  /** The AI's summary is there (a meeting not read yet has none: its card asks for the reading in that place). */
  hasSummary: boolean
  /** 決めたこと and やること as plain lists, where the screen has no proposals to show. */
  outputs: ReactNode
  /** The 案件・プロジェクト field. */
  bundle: ReactNode
  /** The field holds the one thing to press on this card: it goes right under the summary (`BundleFieldContext.onToPress`). */
  bundleFirst: boolean
  /** The tasks its reading made, proposals and tasks alike (not its 「議事録を確認する」). */
  tasks: RecordViewSummary[]
  /** Something it shows changed: the card reads again. */
  onChanged: () => void
}

/** What the screen's 案件・プロジェクト field gets: the record, its current one, and how to say what changed. */
export interface BundleFieldContext {
  record: RecordViewSummary
  version: number
  bundle: RecordViewSummary | null
  /** Taking the current one off (absent when its link cannot be removed by hand). */
  removable: RemovableLink | null
  /** The record's 相手 (its `counterpart` link), for a new one's 相手. */
  counterpart: { id: string; title: string } | null
  /** A meeting's 宿題: the tasks made from it, at their versions (to put into a new one). */
  homework: Array<{ id: string; version: number }>
  /** After a change: the card reads again and says `text`, with 取り消す of `undo` when given. */
  onChanged: (text: string, undo: { recordId: string; version: number } | null) => void
  /** The field now holds the card's one thing to press. It stays so while the card is open: what the press did is read there. */
  onToPress: () => void
}

/**
 * The card a record opens in when it has no screen of its own (read only), with a meeting's, a
 * 来た連絡's and a 案件・プロジェクト's own parts: what it is, its body, fields and 経緯 folded, the AI
 * working on it, and 「つながっているもの」.
 */
export function RecordCard({ companyId, rootPath, recordId, renderSections, renderSource, onLoaded, renderApproval, consultations = [], onConsult, renderBundleField, notDownloadedFolderOf, renderMeeting, onEnded, onMakePrivate, renderPeek, shareFolders = [] }: Props) {
  const { result, reload } = useRecordCard(companyId, recordId, onLoaded)
  // A 案件's やること worked through beside it (tasks-ui.md "Working through a list"): the card drawn again (its tab
  // switched back to) shows the one it showed, while it is still listed.
  const workKey = `bundle:${recordId}`
  const [peek, setPeek] = useState<string | null>(() => {
    const place = placeOf(workKey)
    return place !== null && orderOf(workKey).includes(place) ? place : null
  })
  const work = useWorkThrough({ listKey: workKey, shownId: peek, open: setPeek })
  const [makingPrivate, setMakingPrivate] = useState(false)
  // The record whose field holds the one thing to press (`onToPress`).
  const [toPress, setToPress] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ text: string; undo: { recordId: string; version: number } | null } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [losingSight, setLosingSight] = useState<{ message: string; go: () => Promise<void> } | null>(null)
  // A file, folder, record or consultation dropped on 「つながっているもの」 is linked (owner decision 2026-11-03).
  const linkDrop = useLinkDrop({ companyId, rootPath, targetWord: result?.success ? result.card.record.typeLabel : '記録', onChanged: reload })
  // A 案件・プロジェクト with a file link: ［Google Drive のファイルをつなぐ］ as on the task card (owner decision 2026-11-13).
  const driveOn = result?.success === true && result.card.driveLink === true
  const drive = useDriveLinking(companyId, driveOn)
  if (result === null) {
    return <div className="h-full flex items-center justify-center gap-2 text-xs text-gray-400"><CircleNotch size={14} className="animate-spin" />{CALM.loading}</div>
  }
  if (!result.success) {
    // Not reached (no answer): the calm line and ［もう一度］, as the records table says it; an answer (gone, not allowed) as it is.
    if (result.offline) {
      return <div className="h-full flex items-center justify-center px-6"><Callout tone="offline" role="alert" action={<button type="button" className={SMALL_BUTTON} onClick={reload}>もう一度</button>}>{result.error}</Callout></div>
    }
    return <div className="h-full flex items-center justify-center px-6 text-center text-sm text-gray-500 dark:text-zinc-400" role="alert">{result.error}</div>
  }
  const changed = (text: string, undo: { recordId: string; version: number } | null) => { setError(null); setNotice({ text, undo }); reload() }
  const unlink = async (link: RemovableLink, label: string) => {
    const r = await unlinkRecord(companyId, link)
    if (!r.success) { setError(r.error); return }
    changed(`「${label}」とのつながりを外しました`, r.entryVersion ? { recordId: link.source, version: r.entryVersion } : null)
  }
  const undo = async (target: { recordId: string; version: number }) => {
    const r = await undoRecordChange(companyId, target.recordId, target.version)
    if (r.success) changed('取り消しました', null)
    else setError(r.error)
  }
  const card = result.card
  // The undo a list worked through offers once the card is gone (its next item shown): that one entry, its words if refused.
  const takeBack = (id: string, version: number) => async () => {
    const r = await undoRecordChange(companyId, id, version)
    return r.success ? null : r.error
  }
  // A 来た連絡's ［済んだ］ / ［取り込まない］ / ［対応済みにする］, a 返事のお願い's ［終わりにする］ / ［もう返した］, at the version
  // shown (a run of the AI that wrote meanwhile makes it refused: the card reads again); 取り消す undoes that one entry.
  const DONE_WORDS = { settle: '済んだにしました', handle: '対応済みにしました', drop: SET_ASIDE_WORDS.done, close: '終わりにしました', replied_elsewhere: '「もう返した」で終わりにしました' } as const
  // The ones that end it (its tab and automatic consultations close); 取り込まない only moves it aside.
  const ENDING_ACTIONS = new Set<keyof typeof DONE_WORDS>(['settle', 'handle', 'close', 'replied_elsewhere'])
  const act = async (action: keyof typeof DONE_WORDS) => {
    if (card.version === undefined) return
    setBusy(true)
    const r = await actOnRecord(companyId, card.record.id, action, card.version)
    setBusy(false)
    if (!r.success) { setError(r.error); reload(); return }
    // 「もう返した」 also put its drafts away (the inbox's follow-up): taking the close back would not bring them back.
    changed(DONE_WORDS[action], action === 'replied_elsewhere' ? null : { recordId: card.record.id, version: card.version + 1 })
    if (ENDING_ACTIONS.has(action)) onEnded?.(card.record.id, action === 'replied_elsewhere' ? undefined : takeBack(card.record.id, card.version + 1))
  }
  // A 案件・プロジェクト's buttons (owner FB #30), at the version shown; one that ends it (into a final state of
  // its type: 終える, やめる) also ends it on the screen, like ENDING_ACTIONS. 取り消す undoes that one entry.
  const actBundle = async (a: BundleAction, input: BundleActInput): Promise<string | null> => {
    if (card.version === undefined) return null
    setBusy(true)
    const r = await actOnRecord(companyId, card.record.id, a.action, card.version, input)
    setBusy(false)
    // A change after which the member no longer sees it: the server asks once, in its words; ［やめる］ changes nothing.
    if (!r.success && r.code === LOSE_SIGHT_CODE) {
      const version = card.version
      setLosingSight({ message: r.error, go: async () => {
        setLosingSight(null)
        const again = await actOnRecord(companyId, card.record.id, a.action, version, { ...input, loseSight: true })
        if (!again.success) { setError(again.error); reload(); return }
        // Gone from what the member sees: its tab ends like any record they no longer read.
        onEnded?.(card.record.id)
      } })
      return null
    }
    // The refusal is said where it was pressed (its window, or beside the buttons); the card reads again.
    if (!r.success) { reload(); return r.error }
    changed(bundleDoneWords(a, card.record.type), { recordId: card.record.id, version: card.version + 1 })
    if (a.ends) onEnded?.(card.record.id, takeBack(card.record.id, card.version + 1))
    return null
  }
  const unsettle = async () => {
    if (card.version === undefined) return
    setBusy(true)
    await undo({ recordId: card.record.id, version: card.version })
    setBusy(false)
  }
  // 「見るだけ」 (its feature is off, records.md "Features on and off"): nothing to press on this card.
  const viewOnly = card.featureOff === true
  // 「非公開にする」: only where the server offered it (a public 案件 this member may make private) and the screen can do it.
  const privateOffer = !viewOnly && onMakePrivate && card.detail?.kind === 'bundle' && card.version !== undefined ? card.makePrivate ?? null : null
  const extra = privateOffer ? [{ label: '非公開にする', hint: '参加者だけが見られるようにします', onClick: () => setMakingPrivate(true) }] : []
  const incoming = viewOnly ? null : card.detail?.kind === 'incoming' && card.version !== undefined
    ? <IncomingActions m={card.detail} busy={busy} onAct={a => void act(a)} onUndo={() => void unsettle()}
      openReplies={card.links.filter(l => l.record?.type === 'reply_request' && !l.record.finished).length} />
    : card.detail?.kind === 'reply' && card.version !== undefined
      ? <ReplyRequestActions m={card.detail} busy={busy} onAct={a => void act(a)} />
      : card.detail?.kind === 'bundle' && (card.detail.actions || extra.length > 0) && card.version !== undefined
        ? <BundleActions actions={card.detail.actions ?? { main: null, more: [], people: [] }} busy={busy} onAct={actBundle} extra={extra} />
        : null
  // なんのため・責任者・期限 corrected in their tiles, at the card's version like the buttons.
  const bundleEdit: BundleTileEdit | undefined = !viewOnly && card.detail?.kind === 'bundle' && card.detail.actions && card.version !== undefined
    ? { actions: card.detail.actions, busy, onAct: (a, args) => actBundle(a, { args }) }
    : undefined
  const bundleLink = card.links.find(l => l.bundle && l.record)
  const field = !viewOnly && renderBundleField && (card.detail?.kind === 'meeting' || card.detail?.kind === 'incoming') && card.version !== undefined
    ? renderBundleField({
      record: card.record, version: card.version, bundle: bundleLink?.record ?? null, removable: bundleLink?.removable ?? null, onChanged: changed, onToPress: () => setToPress(card.record.id),
      counterpart: card.links.flatMap(l => (l.counterpart && l.record ? [{ id: l.record.id, title: l.record.title }] : []))[0] ?? null,
      homework: card.detail?.kind === 'meeting' ? card.links.flatMap(l => (l.record?.thing === 'task' && !l.record.minutesReview && l.recordVersion !== undefined && !l.record.finished ? [{ id: l.record.id, version: l.recordVersion }] : [])) : [],
    })
    : null
  const notes = <>
    {error && <p role="alert" className="text-small text-red-600 dark:text-red-400">{error}</p>}
    {notice && (
      <p role="status" className="flex flex-wrap items-center gap-2 rounded-md bg-gray-100 px-2 py-1 text-small dark:bg-zinc-800">
        {notice.text}
        {notice.undo && <button type="button" onClick={() => void undo(notice.undo!)} className="text-link hover:underline">取り消す</button>}
      </p>
    )}
  </>
  // Google Drive files (records.md "Drive and PC file links"): the member's own list or Google's chooser, a pasted /
  // dropped link opening the chooser on that file; each linked at the version the previous one moved to.
  const linkDrive = async (options?: TaskDriveLinkOptions): Promise<string | null> => {
    if (card.version === undefined) return null
    setBusy(true)
    setError(null)
    let r: Awaited<ReturnType<typeof drive.link>>
    try {
      r = await drive.link(card.record.id, card.version, options)
    } finally {
      setBusy(false)
    }
    if (r.done) changed(r.done, null)
    else reload()
    return r.error
  }
  const linkDriveText = (text: string) => {
    // While the chooser is open (busy), another link would open a second chooser window.
    if (busy) return
    const read = drive.fromText(text)
    if ('options' in read) void linkDrive(read.options).then(e => { if (e) setError(e) })
    else setError(read.error)
  }
  const unlinkDrive = async (fileId: string, label: string) => {
    if (card.version === undefined) return
    setBusy(true)
    let r: Awaited<ReturnType<typeof unlinkTypedFile>>
    try {
      r = await unlinkTypedFile(companyId, card.record.id, { kind: 'drive', fileId }, card.version)
    } finally {
      setBusy(false)
    }
    if (!r.success) { setError(r.error); reload(); return }
    // Linked again through the chooser, not 取り消す (as on the task card).
    changed(`「${label}」とのつながりを外しました`, null)
  }
  const driveRows = driveFileRows(card.driveFiles ?? [], busy, viewOnly ? undefined : (fileId, label) => void unlinkDrive(fileId, label),
    // 「中身を確かめ直す」: linked again, which reads it again (owner FB 2026-11-14).
    viewOnly || !driveOn ? undefined : fileId => { void linkDrive({ fileIds: [fileId] }).then(e => { if (e) setError(e) }) })
  const driveExtra: LinkedGroupExtra | null = driveOn && !viewOnly ? {
    name: 'ファイル', kind: 'file',
    action: <DriveLinkAction companyId={companyId} linked={(card.driveFiles ?? []).map(f => f.fileId)} busy={busy} usable={drive.usable} note={drive.note} hint={drive.hint} picking={drive.picking} onStop={drive.stop}
      onLink={chosen => linkDrive(chosen ? { chosen } : undefined)} onLinkText={linkDriveText} />,
    note: driveFilesNote(card.record.typeLabel),
  } : null
  const participants = card.privateFolder && card.participants
    ? <ProjectParticipants companyId={companyId} card={{ privateFolder: card.privateFolder, participants: card.participants, viewers: card.viewers, record: card.record }} onChanged={reload} />
    : null
  const word = card.record.typeLabel || 'プロジェクト'
  const makePrivateDialog = privateOffer && makingPrivate && onMakePrivate && card.version !== undefined
    ? <Suspense fallback={null}><MakePrivateDialog title={card.record.title} word={word} offer={privateOffer} onClose={() => setMakingPrivate(false)}
      onConfirm={async () => {
        const failure = await onMakePrivate({ id: card.record.id, title: card.record.title, version: card.version!, word }, privateOffer)
        if (!failure) changed('参加者だけが見られるようにしました', null)
        else reload()
        return failure
      }} /></Suspense>
    : null
  // 「部署・全社に出す」 from the 「あなただけ」 badge (records.md "Owner-only records"): a まとまり, a 決めたこと or a plugin's record
  // the AI made for the member alone (`widensOnCard`). Its linked records of the member's alone follow only when chosen (off at first); each is its own share.
  const linkedOwn = ownOnlyLinked(card.links, card.record.id)
  const widens = !viewOnly && card.version !== undefined ? widensOnCard(card.record) : null
  const widen = async (target: ShareTarget, alsoLinked: boolean): Promise<string | null> => {
    if (card.version === undefined) return null
    setBusy(true)
    let r: Awaited<ReturnType<typeof shareWithLinked>>
    try {
      r = await shareWithLinked({ id: card.record.id, version: card.version }, alsoLinked ? linkedOwn : [], (id, v) => shareRecord(companyId, id, target, v))
    } finally { setBusy(false) }
    if (r.error !== null) { reload(); return r.error }
    // Where only: who sees it there may be fewer (its type's own people), and the card read again says it.
    const where = 'company' in target ? '全社' : `「${target.name}」`
    const more = r.shown > 0 ? `（つながっている${r.shown}件も）` : ''
    const refused = r.refused > 0 ? `。つながっている${r.refused}件は出せませんでした：${r.firstRefusal ?? ''}` : ''
    // A plugin's record: what the AI made with it and still is the member's alone does not follow by itself.
    const rest = widens === 'department' && linkedOwn.length > r.shown + r.refused ? '。AI が一緒に作った物は、それぞれのカードから出せます' : ''
    changed(`${where}に出しました${more}${refused}${rest}`, null)
    return null
  }
  const widenTo = { folders: shareFolders, company: widens === 'company', byType: widens === 'department', busy, linked: linkedOwn.length, onShare: widen }
  const seenBy = widens ? <ShareWider {...widenTo} /> : null
  // …and the same chooser as a plain button beside the title (usability memo 70): the badge alone was not seen as one.
  const shareButton = widens ? <ShareWider as="button" {...widenTo} /> : null
  const detail = card.detail
  const workable = detail?.kind === 'bundle' && renderPeek
  const cardBody = <CardBody companyId={companyId} seenByOwn={seenBy} shareOwn={shareButton} bundleEdit={bundleEdit} {...(renderPeek && detail?.kind === 'bundle' ? { bundleWork: { listKey: workKey, shown: peek, onOpen: work.show } } : {})} participants={participants} card={card} rootPath={rootPath} incoming={incoming} renderMeeting={viewOnly ? undefined : renderMeeting} onReload={reload} sections={renderSections?.(card.record, reload)} source={renderSource?.(card.record)} renderApproval={renderApproval}
    field={field} fieldFirst={toPress === card.record.id} notes={notes} notDownloadedFolderOf={notDownloadedFolderOf} driveRows={driveRows} driveExtra={driveExtra}
    drop={{ label: `ファイル・フォルダ・${driveExtra ? 'Drive のリンク・' : ''}やること・相談`,
      // A Drive link dragged from the browser is linked too, where the card offers Drive.
      accepts: e => linkDrop.accepts(e) || (!!driveExtra && !busy && mayCarryLink(e.dataTransfer)),
      onDrop: e => { if (linkDrop.accepts(e) || !driveExtra) linkDrop.drop(card.record.id, e); else linkDriveText(droppedText(e.dataTransfer)) },
      notice: <LinkDropNotice notice={linkDrop.notice} busy={linkDrop.busy} /> }} onUnlink={(link, label) => void unlink(link, label)}
    consult={consultationLinks(consultations, onConsult && (press => onConsult({ id: card.record.id, title: card.record.title }, press)))} />
  const dialogs = <>
    {makePrivateDialog}
    <ConfirmDialog isOpen={losingSight !== null} title="この記録が見られなくなります" message={losingSight?.message ?? ''}
      confirmText="変える" cancelText="やめる" danger onConfirm={() => { void losingSight?.go() }} onCancel={() => setLosingSight(null)} />
  </>
  if (!workable) return <>{dialogs}{cardBody}</>
  // The やること finished beside it: the next one takes its place (or, the last, the side closes); the 案件 reads again.
  const peekEnded = (taskId: string, undo?: () => Promise<string | null>) => {
    const title = detail.groups.flatMap(g => g.tasks).find(t => t.id === taskId)?.title ?? 'やること'
    // Taken back, the 案件 reads again too (the やること is listed again, with its place).
    const takeBack = undo && (async () => {
      const failure = await undo()
      if (failure === null) reload()
      return failure
    })
    if (work.ended(taskId, title, takeBack) === 'last') setPeek(null)
    reload()
  }
  return (
    <>
      {dialogs}
      {/* One shape with or without the side, so showing it never redraws the 案件 (the row keeps the focus). */}
      <div className="flex h-full min-h-0">
        <div className="min-w-0 flex-1 overflow-y-auto">{cardBody}</div>
        {peek !== null && <section aria-label="選んだやること" data-work-card={workKey} tabIndex={-1} {...commandArea('list', workKey)}
          className="flex min-w-0 flex-1 flex-col border-l border-border outline-none">
          <WorkThroughBar position={work.position} onStep={work.step} onClose={() => setPeek(null)} />
          <div className="min-h-0 flex-1 overflow-y-auto">{renderPeek(peek, peekEnded)}</div>
        </section>}
      </div>
    </>
  )
}

function CardBody({ companyId, card, rootPath, incoming, renderMeeting, onReload, sections, source, renderApproval, consult, field, fieldFirst, notes, drop, notDownloadedFolderOf, onUnlink, participants, driveRows, driveExtra, bundleEdit, bundleWork, seenByOwn, shareOwn }: {
  companyId: string
  /** The 「あなただけ」 badge that shows it to more people (`ShareWider`), in place of the plain one. */
  seenByOwn: ReactNode
  /** ［部署・全社に出す］ beside the title (`ShareWider as="button"`), for the same record as `seenByOwn`. */
  shareOwn?: ReactNode
  bundleEdit?: BundleTileEdit
  /** A 案件's やること worked through beside it (absent: a row opens it in a tab). */
  bundleWork?: BundleWork
  /** Linked Google Drive files' rows, and ［Google Drive のファイルをつなぐ］ where the card offers it. */
  driveRows: LinkedRow[]
  driveExtra: LinkedGroupExtra | null
  /** A 非公開 案件・プロジェクト's 参加者 (`ProjectParticipants`). */
  participants?: ReactNode
  drop: LinkedDrop
  /** A 来た連絡's ［済んだ］ and its 「…」 (`IncomingActions`), a 返事のお願い's ［終わりにする］, or a 案件・プロジェクト's ［終える］ (`BundleActions`), beside the title. */
  incoming: ReactNode
  renderMeeting?: Props['renderMeeting']
  onReload: () => void
  notDownloadedFolderOf?: NotDownloadedFolderOf
  card: RecordCardView; rootPath: string; sections?: ReactNode; source?: ReactNode; renderApproval?: (approvalId: string) => ReactNode
  consult: ReturnType<typeof consultationLinks>; field: ReactNode; fieldFirst: boolean; notes: ReactNode; onUnlink: (link: RemovableLink, label: string) => void
}) {
  const { record, detail } = card
  const [historyOpen, setHistoryOpen] = useState(false)
  const linked = card.links.flatMap(l => (l.record ? [l.record] : []))
  const chips = <>
    {record.stateLabel && <Chip tone="accent">{record.stateLabel}</Chip>}
    {detail?.kind === 'incoming' && incomingNeedsReply(detail.needsReply, linked) && <Chip tone="amber">返事が要る</Chip>}
    <RecordMarks record={record} personal={false} />
  </>
  let from: ReactNode = null
  let actions: ReactNode = null
  let body: ReactNode = record.summary ? <p className="whitespace-pre-wrap text-[14px] leading-relaxed">{record.summary}</p> : null
  if (detail?.kind === 'meeting') {
    from = <MeetingLine m={detail} />
    const decisions = linked.filter(r => r.thing === 'decision')
    const tasks = linked.filter(r => r.thing === 'task' && !r.minutesReview)
    const summary = <MeetingSummary m={detail} brief={fieldFirst} />
    const outputs = <MeetingOutputs decisions={decisions} tasks={tasks} />
    body = renderMeeting ? renderMeeting(record, { summary, hasSummary: !!detail.summary, outputs, bundle: field, bundleFirst: fieldFirst, tasks, onChanged: onReload }) : <>{summary}{outputs}{field}</>
  } else if (detail?.kind === 'incoming') {
    from = <IncomingLine m={detail} />
    actions = <>{incoming}{detail.open && <OpenButton link={detail.open} />}</>
    body = <IncomingBody m={detail} />
  } else if (detail?.kind === 'bundle') {
    actions = incoming
    body = <>{participants}<BundleBody b={detail} renderApproval={renderApproval} {...(bundleEdit ? { edit: bundleEdit } : {})} {...(bundleWork ? { work: bundleWork } : {})} /></>
  } else if (detail?.kind === 'reply') {
    actions = incoming
  }
  // A bundle's やること say whose turn they are on the right too.
  const turns = new Map(detail?.kind === 'bundle' ? detail.groups.flatMap(g => g.tasks.map(t => [t.id, t.turn] as const)) : [])
  // The 案件 shown at the head is not repeated on the right; where it came from (fixed) has no 「…」.
  const removable = new Map(card.links.flatMap(l => (l.record && l.removable ? [[l.record.id, l.removable] as const] : [])))
  const shownAtHead = field ? new Set(card.links.filter(l => l.bundle && l.record).map(l => l.record!.id)) : new Set<string>()
  const rows = [...linkRows(card.links, rootPath, notDownloadedFolderOf).filter(r => !shownAtHead.has(r.key)).map(r => ({
    ...(turns.has(r.key) ? { ...r, sub: turns.get(r.key) ?? undefined } : r),
    ...(removable.has(r.key) ? { menu: [{ label: 'つながりを外す', hint: '相手の記録は消えません', onClick: () => onUnlink(removable.get(r.key)!, r.label) }] } : {}),
  })), ...driveRows, ...(detail?.kind === 'meeting' ? meetingOpenRows(detail) : []), ...consult.rows]
  // ［この件を相談する］ beside the title; a meeting's panel has its own ［この会議について相談する］ (one button, not two).
  const ask = detail?.kind === 'meeting' && renderMeeting ? null : consult.ask
  // A meeting's chip says the AI has read it: the band stays only while the AI works.
  const ai = detail?.kind === 'meeting' && !card.ai?.working ? null : card.ai
  return (
    <RecordPage testId="record-card" kind={record.thing} name={record.typeLabel} title={record.title} chips={chips} from={from} actions={actions || shareOwn || ask ? <>{actions}{shareOwn}{ask}</> : null}
      seenBy={seenByOwn ?? (card.viewers ? <SeenBy who={detail?.kind === 'meeting' ? meetingSeenWords(detail.attendees.length, card.viewers) : card.viewers.text} /> : record.personal ? <SeenBy who={ONLY_YOU} /> : null)}
      top={card.featureOff || ai ? <>{card.featureOff && <FeatureOffBand retired={card.retired ?? null} />}{ai && <AiBand ai={ai} onShowHistory={() => setHistoryOpen(true)} />}</> : null}
      bottomLast={detail?.kind === 'meeting'}
      bottom={<><HistoryFold lines={card.history} open={historyOpen} onToggle={setHistoryOpen} /><FieldsFold fields={card.fields} /></>}
      links={<LinkedColumn rows={rows} notice={notes} drop={drop} extras={[...(driveExtra ? [driveExtra] : []), ...(consult.extra ? [consult.extra] : [])]} first={record.thing === 'bundle' ? 'task' : undefined} />}>
      {detail?.kind !== 'meeting' && field}
      {body}
      {card.sites && !card.featureOff && <SiteStates companyId={companyId} recordId={record.id} rows={card.sites} onKept={onReload} />}
      {card.reminders && !card.featureOff && <RecordReminders key={record.id} companyId={companyId} recordId={record.id} calls={recordReminders()} />}
      {source}
      {sections}
    </RecordPage>
  )
}

/** 「見るだけ」: a feature that is off, or a type a migration keeps so (records.md "Retired types"), each in its own words. */
function FeatureOffBand({ retired }: { retired: TypeRetirementReason | null }) {
  const words = retired ? TYPE_RETIREMENT_WORDS[retired] : { note: FEATURE_OFF_NOTE, detail: FEATURE_OFF_DETAIL }
  return (
    <p data-testid="feature-off" role="note" className="mb-3 rounded-md bg-gray-100 px-3 py-2 text-small leading-relaxed text-gray-700 dark:bg-zinc-800 dark:text-zinc-300">
      <span className="font-medium">{words.note}</span>
      <span className="block text-small text-gray-500 dark:text-zinc-400">{words.detail}</span>
    </p>
  )
}
