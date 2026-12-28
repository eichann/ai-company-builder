import { appCardKind } from './app-card'
import { DRAFT_BASIS_LIMITS, REPLY_CONTEXT_KINDS, type DraftBasisView } from '../../shared/core/reply-context'
import { CONTENT_HASH_RE } from '../../shared/core/fixed-content'
import { ATTACHMENT_LIMITS, attachmentRecordOf, isAttachmentOrigin, RECIPIENT_SOURCE_LABELS, RECIPIENT_SOURCES, RESEND_REASON_MAX, replySubject, resendReasonOf, sanitizeAttachmentName, SHA256_HEX_RE, type RecipientSource } from '../../shared/core/mail'
import { RECORD_ID_RE } from '../../shared/core/records'
import { SOURCE_KINDS }
 from '../../shared/core/source-slots'
import { mailToAiText, sendNamesWhomShown } from '../../shared/core/outbound-words'
import type { MailAfterSent, MailAlreadySent, MailAttachmentView, MailRecipientsView, MailRecipientView, OutboundMailState, OutboundMailView } from '../../shared/types/outbound-mail'
import type { ThreadView } from '../../shared/types/threads'
import { incomingMessageOf } from './threads'

/**
 * The chat's mail card (milestone 4 G8, `.claude/rules/outbound-mail.md`): when
 * the member's AI drafts a mail (`mail_draft_create` / `mail_draft_update`),
 * main adds the draft to the reply as a data part; it is stored with the
 * message (`mailDrafts`). The card is drawn by the app — the AI's text appears
 * only inside the draft's fields — and its buttons are the person's own,
 * through IPC with the member's session: edit (a new version), 「この内容で送る」
 * (sends the hash of the version shown), 送られていた／送られていなかった, 捨てる.
 * No jargon on the card (no ハッシュ / OAuth).
 */
export const MAIL_DRAFT_PART_TYPE = 'data-mail-draft'

export interface MailDraftCard {
  /** The card's own id (one per tool call). */
  id: string
  companyId: string
  conversationId: string | null
  /** The draft as the server answered (its version and hash: the send carries this hash). */
  draft: OutboundMailView
  /** The AI drafted it (the credential decided). */
  byAi: boolean
  at: string
}

/** The Google permissions a send can ask for from the card (the server's `needsGoogleConsent`). */
export const MAIL_CONSENTS = ['mail', 'inbox', 'minutes'] as const
export type MailConsent = (typeof MAIL_CONSENTS)[number]

export const MAIL_WORDS = {
  slackDraft: 'Slack の返事の下書き',
  slackWhere: '元の Slack のスレッドに、あなたとして返します。',
  /** A colleague's Slack reply the member may read: never 「あなたとして」. */
  slackWhereOthers: '元の Slack のスレッドへの、ほかの人の返事です。',
  /** A first message to one colleague: no thread, and whom it goes to is on the card. */
  chatDraft: 'Slack で送る文の下書き',
  chatWhere: 'Slack（この人に直接、あなたの名前で）',
  chatWhereOthers: 'ほかの人が Slack で送った文です。',
  sendToUnread: 'だれに送るかを読めないため、ここからは送れません。',
  /** The reply box under a 連絡 (its text is edited in place, so ［送る］ is the one press). */
  sendNow: '送る',
  replyBoxLabel: '返事（ここで直せます。送るのは、この文です）',
  /** The reply box with no draft (inbox.md "The message and the reply on the card"): the member writes the reply. */
  replyWriteLabel: '返事（ここに書いて［送る］を押すと、この文で送ります）',
  replyWritePlaceholder: '返事を書いてください',
  replyPreparing: 'AI が返事の下書きを作っています。待たずに、ここに書いて送ることもできます。',
  replyTo: '宛先',
  replyPickTo: '宛先を 1 人以上選んでください。',
  replyNoRecipients: 'このスレッドの相手を読めないため、ここからはメールで返せません。',
  replyLoading: '返事の宛先を読み込んでいます…',
  // The contact view does not say who made a draft: it may be the AI's, or the member's own whose create answer was lost.
  draftExists: 'この連絡の返事の下書きがあります。箱には、あなたが書いた文を残しています。このまま［送る］と、あなたの文で送ります。',
  useDraft: '下書きを使う（いま書いた文は消えます）',
  askAi: 'AI に相談する',
  askAiHint: 'この連絡について AI に相談します（下書きを頼むこともできます）。何も送りません',
  replyBoxName: '返事の本文',
  editRecipients: '宛先・件名を直す',
  replyBoxNoUndoMail: '送ったメールは取り消せません。',
  replyBoxNoUndo: '送った返事は取り消せません。',
  replyBoxChangedKept: '下書きがほかの所（AI など）で変わりました。箱には、あなたが直した文を残しています。このまま［送る］と、箱の文で送ります。',
  /** The card's one line: to whom, and what a press does. `whom`: `whomTitled`; null (a thread, nobody readable): the kind's own name. */
  willSend: (whom: string, slack: boolean) => `${whom}へ、${slack ? 'Slack で' : 'メールを'}送ります`,
  willReplyInThread: 'Slack のスレッドに、返事を送ります',
  draftTo: (whom: string, slack: boolean) => `${whom}への${slack ? ' Slack の文' : 'メール'}`,
  sentTo: (whom: string) => `${whom}へ送りました`,
  /** Behind ［くわしく］: where each address came from. */
  recipientSources: '宛先の出どころ',
  leftOut: (lines: readonly string[]) => `書かなかったこと：${lines[0]}${lines.length > 1 ? ` ほか${lines.length - 1}つ` : ''}`,
  /** A file's pages, small. */
  seeLarge: '大きく見る',
  seeSmall: '小さくする',
  confirmTitle: '送る前に、もう一度確かめてください',
  /** The one press that sends: on the card, which shows everything that goes; the reply box's confirm step has it too. */
  confirmSend: 'この内容で送る',
  firstTime: 'はじめて送る相手',
  from: '差出人',
  /** Where a Slack message goes, beside whom. */
  where: '送り先',
  /**
   * A place marked 「要確認」, by the AI or by the member (shared/core/unfilled-marks.ts). `how`: the text is the reply box;
   * a box stands at each mark; or a mark written another way, with no box.
   */
  unfilledPlaceholder: (what: string) => what || '要確認',
  unfilledBox: (what: string) => `要確認の所${what ? `：${what}` : ''}`,
  unfilledNote: (whats: readonly string[], how: 'reply' | 'boxes' | 'edit') => {
    const named = whats.filter(Boolean).join('、')
    return `「要確認」の印が ${whats.length} つ残っています${named ? `（${named}）` : ''}。${
      how === 'boxes' ? '色のついた欄に入れると、その言葉で送ります。' : how === 'reply' ? '印の所を書き直してください。' : '［直す］で、印の所を書き直してください。'}`
  },
  unfilledAsk: 'このまま送ると、「要確認」の印も相手に届きます。',
  unfilledFill: '欄に入れる',
  unfilledSend: '印を残したまま送る',
  links: (n: number) => `本文にリンクが ${n} つあります`,
  bodyMore: '本文にはまだ続きがあります。枠の中を下へ動かすと読めます。',
  bodyEnd: '本文はここまでです。',
  /** The draft changed while its card was open: the card shows the new one, or keeps what the member is writing and says so. */
  movedShown: (byAi: boolean) => `${byAi ? 'AI が下書きを直した' : '下書きが変わった'}ので、新しい内容を出しました。`,
  movedKept: (byAi: boolean) => `${byAi ? 'AI が下書きを直しました' : '下書きが変わりました'}。書きかけの文は残しています。`,
  filesMoved: '付いているファイルが変わりました。確かめてください。',
  seeMoved: '新しい下書きを見る（書きかけの文は消えます）',
  /** The draft changed elsewhere since it was drawn: what is shown now has not been sent. */
  changedShown: '内容が変わったので、新しい内容を出しました。まだ送っていません。確かめてから、もう一度押してください。',
  recipientsChanged: '宛先が変わりました。',
  recipientsChangedShown: '宛先が変わったので、新しい宛先と内容を出しました。まだ送っていません。確かめてから、もう一度押してください。',
  /** The line just above the send button (`sendTarget`). */
  sendTo: '送る相手',
  sendToThread: '元の Slack のスレッド',
  sendToFirst: 'はじめて',
  sendToMore: (n: number) => ` ほか ${n} 人`,
  sendToMoreFirst: (n: number) => `はじめて ${n} 人`,
  sendToFiles: (n: number) => `ファイル ${n} つ`,
  /** Pressed before the mail and whom it goes to had been on screen a moment (`MailSendButton`). */
  pressedEarly: 'まだ送っていません。送る相手と内容を確かめてから、もう一度押してください。',
  /** A reply carrying the time its AI chose (inbox.md "A meeting time the AI chose for a reply"). */
  /**
   * `onCalendar`: what the server said sending does (`scheduleOnCalendar`, audit H04). Not said (an older server, a card
   * stored before) → only the time, neither promised nor denied.
   */
  schedule: (s: { date: string; start: string; end: string }, onCalendar: boolean | undefined) => {
    const when = `${Number(s.date.slice(5, 7))}/${Number(s.date.slice(8, 10))} ${s.start}–${s.end}`
    if (onCalendar === undefined) return `この返事は ${when} でお受けします。`
    return onCalendar
      ? `このまま送ると、${when} をあなたのカレンダーに入れます（ほかの予定と重なっていれば入れません。入れたときは、この連絡の経緯と知らせに出ます。直して送ったときは、送った文から日時を読み取ります）。`
      : `この返事は ${when} でお受けします。カレンダーには入りません（「自動で進める」とカレンダーへの許可があり、あなたの返事のお願いへの返事のときだけ入れます）。必要なら、ご自分で入れてください。`
  },

  wasSent: '送られていた',
  wasNotSent: '送られていなかった',
  discard: '捨てる',
  edit: '直す',
  save: '保存する',
  /** Above the send button: what the AI did not know, and may have guessed. */
  unconfirmed: '確かめられなかったこと',
  consent: 'メールを送る許可',
  consentNote: 'メールを送るには、Google で「メールを送る許可」が要ります。',
  /** A recipient cannot be verified for want of the member's own permission (RECIPIENTS_UNVERIFIABLE). */
  consentInbox: '受信を読むことを許可する',
  consentInboxNote: '返事の宛先を確かめるには、Google で「受信を読む」の許可が要ります。何も送っていません。',
  consentMinutes: '予定と議事録を読むことを許可する',
  consentMinutesNote: '宛先を確かめるには、Google で「予定と議事録を読む」の許可が要ります。何も送っていません。',
  openSlackSettings: 'Slack の設定を開く',
  setFirst: '先に確かめる物があります。一緒に用意されたものが決まってから送れます。',
  setWaits: (name: string | null) => `${name ? `${name}さん` : 'ほかの人'}の承認を待っています。承認されたら送れます。`,
  openSet: 'まとめて確かめる',
  readAgain: '読み直す',
  sendingNow: 'いま送っている途中です。少し待ってから［読み直す］を押すと、送れたか分かります。',
  lostStill: 'まだ送れたか確かめられません。少し待ってから、もう一度［読み直す］を押してください。',
  lostTooSoon: 'まだ記録がありません。少し待ってから、もう一度確かめてください。',
  lostNotSent: '読み直しました。送った記録はありません。送るときは、もう一度送るボタンを押してください。',
  byAi: 'AI が下書き',
  awaitReply: (day: string) => `返事を待つ（来なければ ${day}の朝に知らせる）`,
  /** What the mail's sending moves with it; once sent, that it did not (`OutboundMailView.afterSent`). */
  afterSent: (a: MailAfterSent) => (a.state ? `送ると、「${a.record}」を「${a.state}」に進めます。` : `送ると、「${a.record}」の［${a.action}］も一緒に行います。`),
  /** Before it is sent: a business's step reads its answer (`OutboundMailView.answerRead`). */
  answerRead: '返信が届いたら、あなたの AI が読んで、次の用意をします。',
  afterKnownSent: (a: MailAfterSent) => `［送られていた］を押すと、「${a.record}」${a.state ? `を「${a.state}」に進めます` : `の［${a.action}］も一緒に行います`}。`,
  notMoved: (a: MailAfterSent) => `メールは送れましたが、「${a.record}」はまだ進んでいません。開いて［${a.action}］を押してください。押せない時は、担当の人に頼んでください。`,
  awaitReplyTitle: '返事を待つと',
  awaitReplyDay: '知らせる日',
  awaitReplyNote: '相手から返事が来たら AI が中身を確かめます。来なければ、その日に AI が催促の下書きを用意します（送るのはあなたです）。',
  awaitReplyPickDay: '知らせる日を選んでください。',
  waitingReply: (day: string) => `相手の返事を待っています（来なければ ${day}の朝に知らせます）。`,
  attachments: '付いているファイル',
  openAttachment: '開いて確かめる',
  removeAttachment: '外す',
  /** An older server gives no reason (its only rule was 30 days after sent / discarded): neutral words. */
  attachmentGone: '保存の期間を過ぎたため、サーバーから消しました',
  attachmentOpened: 'ファイルを開きました。',
  /** A file from a folder only some members read; never the folder's name. */
  attachmentOrigin: { private: '限られた人だけが見られる資料です', unknown: '限られた資料かどうか確かめられませんでした' },
  /** A PDF this app made from a document, and when; `asOf`: the document changed or went since, and no new one could be made. */
  attachmentMade: ({ at, remade, asOf }: { at: string; remade?: true; asOf?: true }) => {
    const d = new Date(at)
    const when = `${d.getMonth() + 1}月${d.getDate()}日 ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
    return asOf ? `${when} に作った PDF です。もとの資料から作り直せなかったため、このときのままです。`
      : remade ? `資料が変わったので PDF を作り直しました（${when}）` : `資料から作った PDF（${when}）`
  },
  /** The document still shows places marked 「要確認」. */
  attachmentUnfilled: (n: number) => `この資料に「要確認」の印が ${n} つ残っています。もとの資料を直すと（AI にも頼めます）、次にこのカードを開いた時に PDF を作り直します。`,
  attachmentOfRecord: '記録から作った PDF です。',
  /** The document is another one than when the mail's words were written. */
  attachmentRecordChanged: 'この下書きを書いたあとに記録が変わり、PDF を作り直しました。本文は前に書いたままです。金額などが合っているか確かめてください。',
  attachmentNotRenewed: '元の仕事の内容が変わりましたが、PDF を作り直せませんでした。このままでは送れません。ファイルを外すと、メールだけを送れます。',
  attachmentsChecking: '付いているファイルを確かめています。もとの資料が変わっていれば、PDF を作り直します。',
  alreadySentOpen: '開く',
  alreadySentAsk: '送る前に、先に送られたメールを確かめてください。それでも送るときは、理由をひとこと書いてください（経緯に残ります）。',
  /** The earlier mail is its parties' alone (当事者だけ): nothing to open, so nothing to check first. */
  alreadySentAskHidden: '二重に送らないよう、本当に送るかを考えてください。それでも送るときは、理由をひとこと書いてください（経緯に残ります）。',
  resendReason: 'それでも送る理由',
  resendReasonPlaceholder: '例：先方から別の担当者にも送ってほしいと言われたため',
  resendButton: 'それでも送る',
  dontSend: '送らない',
} as const

/**
 * Whether the reply box's ［送る］ goes through the confirm step instead of sending at once (independent review of #1077):
 * whatever that step warns of — 「返事を待つ」 offered, more links than the version the box started from, files attached,
 * an address the company has not written to before. `before`: the draft as shown when ［送る］ was pressed.
 */
export function replyNeedsConfirm(before: Pick<OutboundMailView, 'linkCount'>, shown: OutboundMailView): boolean {
  return !!shown.awaitReply || shown.linkCount > before.linkCount || (shown.attachments?.length ?? 0) > 0
    || [...shown.to, ...shown.cc].some(r => r.firstTime)
}

/**
 * Where a reply written on a 連絡's card goes, before any draft exists (inbox.md "The message and the reply on the card"):
 * mail — the thread's people as the server offers them (source `thread`), the sender of the other side's newest message
 * ticked (a reply, not a reply to all: the member ticks more), and the reply's subject; Slack — nothing to choose.
 */
export function replyDefaults(thread: ThreadView, offered: MailRecipientsView | null): { subject: string; choices: MailRecipientView[]; to: string[] } {
  const incoming = incomingMessageOf(thread.messages)
  const choices = (offered?.recipients ?? []).filter(r => r.source === 'thread')
  const sender = incoming && !incoming.mine && incoming.fromAddress ? incoming.fromAddress.toLowerCase() : null
  const to = sender ? choices.filter(r => r.email.toLowerCase() === sender).map(r => r.ref).slice(0, 1) : []
  return { subject: replySubject(incoming?.subject ?? ''), choices, to }
}

/** `1234567` → 「1.2 MB」 (the card's size of a file). */
export function fileSizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${bytes} バイト`
}

export const MAIL_STATE_LABELS: Record<OutboundMailState, string> = {
  draft: '下書き',
  sent: '送りました',
  unknown: '届いたか分かりません',
  discarded: '捨てました',
}

export const sourceLabel = (s: RecipientSource) => RECIPIENT_SOURCE_LABELS[s]

/** How a recipient is shown: 「鈴木 一郎 <suzuki@…>（カレンダーの参加者）」. */
export function recipientLine(r: Pick<MailRecipientView, 'email' | 'name' | 'source'>): string {
  return `${r.name ? `${r.name} <${r.email}>` : r.email}（${sourceLabel(r.source)}）`
}

/** 「鈴木 一郎さん ほか3人」, for a title: the first of 宛先, everyone else counted. Null: nobody to name. */
export function whomTitled(d: Pick<OutboundMailView, 'to' | 'cc'>): string | null {
  const [first] = d.to
  if (!first) return null
  const more = d.to.length + d.cc.length - 1
  const name = first.name === null ? first.email : /(様|さま|さん|殿|御中)$/.test(first.name) ? first.name : `${first.name}さん`
  return `${name}${more > 0 ? ` ほか${more}人` : ''}`
}

const SEND_TARGET_NAMED = 2

/**
 * Whom a draft goes to, short enough to stand right above its send button (`MailSendButton`): the addresses written to for
 * the first time first, then as the card lists them; the rest counted, and how many of those are new. Null: a chat reply
 * (its thread, no addresses); a first
 * Slack message has its one colleague.
 */
export function sendTarget(d: Pick<OutboundMailView, 'channel' | 'interactionId' | 'to' | 'cc' | 'attachments'>): { shown: MailRecipientView[]; more: number; moreFirst: number; files: number } | null {
  if (d.channel === 'slack' && !sendNamesWhomShown(d)) return null
  const all = [...d.to, ...d.cc].sort((a, b) => Number(b.firstTime) - Number(a.firstTime))
  const rest = all.slice(SEND_TARGET_NAMED)
  return { shown: all.slice(0, SEND_TARGET_NAMED), more: rest.length, moreFirst: rest.filter(r => r.firstTime).length, files: d.attachments?.length ?? 0 }
}

const STATES = new Set<OutboundMailState>(['draft', 'sent', 'unknown', 'discarded'])
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const nul = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null)

function readRecipient(x: unknown): MailRecipientView | undefined {
  if (!x || typeof x !== 'object') return undefined
  const r = x as Record<string, unknown>
  if (!str(r.ref, 40) || !str(r.email, 254) || !(RECIPIENT_SOURCES as readonly string[]).includes(r.source as string)) return undefined
  return { ref: r.ref, email: r.email, name: nul(r.name, 100), source: r.source as RecipientSource, firstTime: r.firstTime === true }
}

/** A draft view from the server or storage, validated (undefined when malformed). */
export function readMailDraft(data: unknown): OutboundMailView | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (!str(d.id, 80) || !STATES.has(d.state as OutboundMailState) || typeof d.version !== 'number' || !str(d.hash, 80) || !CONTENT_HASH_RE.test(d.hash)) return undefined
  if (!str(d.from, 254) || typeof d.subject !== 'string' || d.subject.length > 1000 || !Array.isArray(d.to) || !Array.isArray(d.cc) || d.to.length > 50 || d.cc.length > 50) return undefined
  const to = d.to.map(readRecipient)
  const cc = d.cc.map(readRecipient)
  if (to.some(r => !r) || cc.some(r => !r)) return undefined
  const body = typeof d.body === 'string' && d.body.length <= 50_000 ? d.body : null
  return {
    id: d.id, state: d.state as OutboundMailState, version: d.version, hash: d.hash,
    channel: d.channel === 'slack' ? 'slack' : 'email', interactionId: nul(d.interactionId, 80), from: d.from,
    to: to as MailRecipientView[], cc: cc as MailRecipientView[], subject: d.subject, body, bodyDeleted: body === null,
    linkCount: typeof d.linkCount === 'number' ? d.linkCount : 0,
    meetingId: nul(d.meetingId, 80), bundleId: nul(d.bundleId, 80), sentAt: nul(d.sentAt, 40), providerMessageId: nul(d.providerMessageId, 100),
    // Absent or malformed: not the member's own (never told to the AI as theirs).
    ...(typeof d.byMe === 'boolean' ? { byMe: d.byMe } : {}),
    lastChangedBy: d.lastChangedBy === 'ai' ? 'ai' : 'human',
    ...(d.wordsBy === 'ai' || d.wordsBy === 'human' ? { wordsBy: d.wordsBy } : {}),
    updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt.slice(0, 40) : '',
    ...readAwaitReply(d.awaitReply),
    attachments: readAttachments(d.attachments),
    ...readSchedule(d.schedule),
    ...readAfterSent(d.afterSent),
    ...(d.answerRead === true ? { answerRead: true as const } : {}),
    ...(typeof d.scheduleOnCalendar === 'boolean' ? { scheduleOnCalendar: d.scheduleOnCalendar } : {}),
    ...readBasis(d.basis),
    ...readEarlierToSame(d.earlierToSame),
  }
}

/** An earlier message to the same colleague on the same やること; `messageId`: the record ［開く］ opens — that message, or the やること for a 任せた催促 (absent or malformed: none shown, and the server refuses a send that did not show one). */
function readEarlierToSame(v: unknown): Pick<OutboundMailView, 'earlierToSame'> {
  if (!v || typeof v !== 'object') return {}
  const e = v as Record<string, unknown>
  if (!str(e.sendId, 80) || e.sendId === '' || !str(e.messageId, 80) || !RECORD_ID_RE.test(e.messageId) || !str(e.message, 300)) return {}
  return { earlierToSame: { sendId: e.sendId, messageId: e.messageId, message: e.message } }
}

/**
 * What the AI looked up for the draft (「調べたこと」), as the server said it — its author's alone (absent or malformed:
 * no line on the card; an older server sends none).
 */
function readBasis(v: unknown): Pick<OutboundMailView, 'basis'> {
  if (!v || typeof v !== 'object') return {}
  const b = v as Record<string, unknown>
  const lines = (x: unknown): string[] | null => (Array.isArray(x) && x.length <= DRAFT_BASIS_LIMITS.lines && x.every(s => typeof s === 'string' && s.length <= DRAFT_BASIS_LIMITS.lineChars) ? x as string[] : null)
  const unconfirmed = lines(b.unconfirmed)
  const leftOut = lines(b.leftOut)
  if (typeof b.lookedUp !== 'boolean' || !unconfirmed || !leftOut || !Array.isArray(b.sources) || b.sources.length > DRAFT_BASIS_LIMITS.sources) return {}
  const sources: DraftBasisView['sources'] = []
  for (const x of b.sources) {
    const s = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
    if (!str(s.id, 80) || typeof s.title !== 'string' || s.title.length > 300 || !(REPLY_CONTEXT_KINDS as readonly unknown[]).includes(s.kind)) return {}
    sources.push({ id: s.id, kind: s.kind as DraftBasisView['sources'][number]['kind'], title: s.title })
  }
  return { basis: { lookedUp: b.lookedUp, sources, unconfirmed, leftOut } }
}

/** The record a mail's sending moves, as the server said it (absent or malformed: none shown). */
function readAfterSent(v: unknown): Pick<OutboundMailView, 'afterSent'> {
  if (!v || typeof v !== 'object') return {}
  const a = v as Record<string, unknown>
  if (!str(a.record, 300) || !str(a.action, 200) || (a.state !== null && !str(a.state, 200))) return {}
  return { afterSent: { record: a.record, action: a.action, state: a.state } }
}

/** The time a reply settles, as the server said it (absent or malformed: none shown). */
function readSchedule(v: unknown): Pick<OutboundMailView, 'schedule'> {
  if (!v || typeof v !== 'object') return {}
  const s = v as Record<string, unknown>
  const time = (x: unknown): x is string => typeof x === 'string' && /^\d{2}:\d{2}$/.test(x)
  if (typeof s.date !== 'string' || !DAY_RE.test(s.date) || !time(s.start) || !time(s.end)) return {}
  return { schedule: { date: s.date, start: s.start, end: s.end } }
}

const readNow = (now: unknown) => (typeof now === 'string' && SHA256_HEX_RE.test(now) ? { now } : {})
function recordMade(v: unknown): Pick<MailAttachmentView, 'record'> {
  const record = attachmentRecordOf(v)
  return record ? { record: { ...record, ...((v as { changed?: unknown }).changed === true ? { changed: true as const } : {}), ...readNow((v as { now?: unknown }).now) } } : {}
}

/** The files of a version as the server listed them (none: an older server, a stored card from before, or a malformed list). */
function readAttachments(v: unknown): MailAttachmentView[] {
  if (!Array.isArray(v) || v.length > ATTACHMENT_LIMITS.count) return []
  const out: MailAttachmentView[] = []
  for (const x of v) {
    if (!x || typeof x !== 'object') return []
    const a = x as Record<string, unknown>
    if (typeof a.name !== 'string' || sanitizeAttachmentName(a.name) !== a.name || typeof a.size !== 'number' || !Number.isInteger(a.size) || a.size <= 0
      || typeof a.sha256 !== 'string' || !SHA256_HEX_RE.test(a.sha256)) return []
    const gone = a.bytesDeleted === true
    const why = gone && typeof a.bytesDeletedText === 'string' && a.bytesDeletedText.length > 0 && a.bytesDeletedText.length <= 200 ? a.bytesDeletedText : null
    out.push({ name: a.name, size: a.size, sha256: a.sha256, bytesDeleted: gone, ...(why ? { bytesDeletedText: why } : {}),
      // A mark this app does not know is read as 「確かめられませんでした」, never as nothing.
      ...recordMade(a.record),
      ...(a.origin === undefined ? {} : { origin: isAttachmentOrigin(a.origin) ? a.origin : 'unknown' as const }) })
  }
  return out
}

/** 「返事を待つ」 as the server offered it (absent: not offered — a reply, Slack, an older server or a card stored before). */
function readAwaitReply(v: unknown): Pick<OutboundMailView, 'awaitReply'> {
  if (!v || typeof v !== 'object') return {}
  const a = v as Record<string, unknown>
  if (typeof a.defaultUntil !== 'string' || !DAY_RE.test(a.defaultUntil)) return {}
  const chosen = typeof a.chosenUntil === 'string' && DAY_RE.test(a.chosenUntil) ? a.chosenUntil : null
  return { awaitReply: { expected: a.expected === true, defaultUntil: a.defaultUntil, chosenUntil: chosen } }
}

/** A stored / streamed card, validated (undefined when malformed). */
export function readMailDraftCard(data: unknown): MailDraftCard | undefined {
  if (!data || typeof data !== 'object') return undefined
  const c = data as Record<string, unknown>
  if (!str(c.id, 200) || !str(c.companyId, 200) || !str(c.at, 40)) return undefined
  const draft = readMailDraft(c.draft)
  if (!draft) return undefined
  return { id: c.id, companyId: c.companyId, conversationId: typeof c.conversationId === 'string' ? c.conversationId : null, draft, byAi: c.byAi === true, at: c.at }
}

/**
 * What the AI is told about a draft it made, changed or showed again (`shown`): the content and
 * its state, never a claim that the AI sent anything.
 */
export function aiMailSummary(draft: OutboundMailView, shown = false): Record<string, unknown> {
  return {
    id: draft.id, version: draft.version, state: draft.state,
    to: draft.to.map(r => ({ ref: r.ref, email: r.email, name: r.name, source: r.source })),
    cc: draft.cc.map(r => ({ ref: r.ref, email: r.email, name: r.name, source: r.source })),
    subject: draft.subject, body: draft.body,
    // Who wrote the words as they are (a version that only attached files is not theirs): a step decides by it whether
    // the words are its own to rewrite. An older server: the latest version's author.
    lastChangedBy: draft.wordsBy ?? draft.lastChangedBy,
    // Names and sizes only (never a path): the member opens each file on the card.
    // A file retention removed says so (the member attaches it again to send it).
    attachments: (draft.attachments ?? []).map(a => ({ name: a.name, size: a.size, ...(a.bytesDeleted ? { removed: a.bytesDeletedText ?? MAIL_WORDS.attachmentGone } : {}),
      ...(a.record ? { record: a.record.id, document: a.record.document } : {}), ...(a.record?.now ?? a.record?.changed ? { changed: recordChangedForAi(a.record.now ?? a.record.digest) } : {}) })),
    // The meeting time this reply settles (audit H05): shown so the AI can give it again with a change.
    ...(draft.schedule ? { schedule: draft.schedule } : {}),
    ...(draft.earlierToSame ? { alreadySent: `${draft.earlierToSame.message}（カードにも出ています。送るかはメンバーが決めます）` } : {}),
    instruction: mailToAiText(draft, shown ? 'shown' : 'made') + (draft.state === 'draft' && draft.schedule ? SCHEDULE_AGAIN : ''),
  }
}

/** The words are older than the record: what the AI does about it by itself (`digest`: the document of now). */
const recordChangedForAi = (digest: string) => `元の仕事の内容が変わっています。金額などを読み直し、本文を直してください（mail_draft_update に、直した body と documentsRead: ["${digest}"] を一緒に渡す）。`

/** A version without `schedule` settles nothing: the one field an update gives again although it did not change. */
const SCHEDULE_AGAIN = ' This reply settles the meeting time in `schedule`: whenever you change it with mail_draft_update, give schedule again — the time the reply accepts now (the same one unless the member changed it); leave it out only when the reply no longer accepts a time (a version without it settles none).'

/** A send that left this app and whose answer never came (or was no answer): it may have gone. Told by code, never as 「操作できません」. */
export const SEND_RESULT_LOST = 'SEND_RESULT_LOST'
/** How long after a lost answer 「送った記録はありません」 is not said yet: the send may still be reaching the server. */
export const SEND_SETTLES_MS = 15_000
export const SEND_RESULT_LOST_TEXT = '送れたか分かりません。送信済みを確かめてください。'

export const OUTBOUND_MAIL_OFFLINE_TEXT = 'サーバーに接続できないため、いまは操作できません（オフラインの可能性があります）。'

/** 「開いて確かめる」: the file was saved on this PC and handed to the viewer, or why not. */
/** The app's own refusal of a send: a document changed after its attached PDF was made (features/outbound-mail/made-pdfs.ts). */
export const DOCUMENT_CHANGED = 'DOCUMENT_CHANGED'
export const DOCUMENT_CHANGED_TEXT = 'もとの資料が変わったため、まだ送っていません。付いているファイルを確かめてから、もう一度押してください。'

/** In a set sent with one press: a PDF whose document changed or went and could not be made again. */
export const DOCUMENT_STUCK_IN_SET_TEXT = '付いている資料のもとが変わったか無くなり、PDF を作り直せなかったため、まとめては送れません。まだ何も送っていません。このメールは、メールのカードから送ってください。'

/** A place marked 「要確認」 is left in what would go: the server's code for the text, the app's own for a document it made a PDF of. */
export const UNFILLED_LEFT = 'UNFILLED_LEFT'
export const documentUnfilledText = (name: string) => `付いている資料「${name}」に「要確認」の印が残っています。資料を直してから送ってください。何も送っていません。`

/** The bytes read are not the file the draft lists: nothing of them is shown or opened. */
export const ATTACHMENT_NOT_THE_SAME = 'ATTACHMENT_NOT_THE_SAME'
/** Each page of the very file that will be sent, as a picture; `pages: null`: they cannot be shown here. */
export type MailAttachmentPagesResult = { success: true; pages: Array<{ src: string; width: number; height: number; unsure?: true }> | null } | Extract<MailAttachmentOpenResult, { success: false }>
export type MailAttachmentOpenResult = { success: true } | { success: false; offline: boolean; error: string; code?: string }

/** The answer of the card's own actions (IPC `outboundMail:*`), sent with the person's session. */
export type OutboundMailResult =
  | { success: true; draft: OutboundMailView; outcome?: 'sent' | 'unknown'; message?: string; recipients?: MailRecipientsView; recipient?: MailRecipientView }
  | { success: false; offline: boolean; code: string | null; error: string; needsGoogleConsent?: MailConsent; draft?: OutboundMailView; alreadySent?: MailAlreadySent }

/** A version change the card makes (the person's own edit). */
export interface MailDraftEdit {
  expectedVersion: number
  toRefs?: string[]
  ccRefs?: string[]
  subject?: string
  body?: string
}

/**
 * A reply the member writes on a 連絡's card where no draft was made (inbox.md "The message and the reply on the card"):
 * made as their own draft by the server's `POST /outbound { interactionId }`, then sent like any draft. Mail: `toRefs`
 * from the thread's people and the reply's `subject`; Slack: the body only.
 */
export interface MailReplyInput { body: string; toRefs?: string[]; subject?: string }

/** A 来た連絡's id as main lets it leave (the record id rule of shared/core/records.ts, for `interaction` only). */
export const INTERACTION_ID_RE = /^interaction-[0-9a-z]{6,32}$/

/** 「返事を待つ」 ticked on the card at the send: the day to notice silence (`YYYY-MM-DD`; the server checks the range). */
export interface MailAwaitReply { until: string }

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
export function isAwaitReply(v: unknown): v is MailAwaitReply {
  return !!v && typeof v === 'object' && Object.keys(v).length === 1 && typeof (v as MailAwaitReply).until === 'string' && DAY_RE.test((v as MailAwaitReply).until)
}

/** Today on this PC's calendar (`YYYY-MM-DD`): the date picker's first day. */
export function localDay(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

/**
 * 「返事を待つ」 as a card first shows it: ticked when the AI marked the mail, on its default day — none when that day is past
 * (a card shown again days later: the member picks one). `today` is this PC's `YYYY-MM-DD`. One rule for every card.
 */
export function awaitReplyDefault(offer: { expected: boolean; defaultUntil: string } | null, today: string): { on: boolean; day: string } {
  return { on: offer?.expected === true, day: offer && offer.defaultUntil >= today ? offer.defaultUntil : '' }
}

/** `2026-11-06` → 11月6日（金）. */
export function awaitDayLabel(day: string): string {
  if (!DAY_RE.test(day)) return day
  const [y, m, d] = day.split('-').map(Number)
  const dow = '日月火水木金土'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
  return `${m}月${d}日（${dow}）`
}

/** Validation of what the renderer passes to main (main checks again before calling the server). */
export const MESSAGE_ID_RE = /^outbound_message-[0-9a-z]{6,32}$/
/** Whom the person was shown (a first Slack message: one colleague's address), as the send names them. */
export function isShownRecipients(v: unknown): v is string[] {
  return Array.isArray(v) && v.length === 1 && str(v[0], 254)
}
/** The earlier message the person was shown (`earlierShown`: its send's id, or null for none). */
export function isShownEarlier(v: unknown): v is string | null {
  return v === null || (str(v, 80) && v !== '')
}
export function isAttachmentId(v: unknown): v is string {
  return typeof v === 'string' && SHA256_HEX_RE.test(v)
}
/** The files the person was shown, as the send names them (each a sha256; at most the limit). */
export function isShownAttachments(v: unknown): v is string[] {
  return Array.isArray(v) && v.length <= ATTACHMENT_LIMITS.count && v.every(isAttachmentId)
}
/** 「それでも送る」's reason as main lets it leave: one line, 1–200 characters (the server's own rule). */
export function isResendReason(v: unknown): v is string {
  return typeof v === 'string' && v.length <= RESEND_REASON_MAX * 2 && resendReasonOf(v) !== null
}

/** The earlier send of a 409 `ALREADY_SENT_FOR_SOURCE`, or null when it is not one. */
export function readAlreadySent(v: unknown): MailAlreadySent | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (!(SOURCE_KINDS as readonly unknown[]).includes(o.kind) || typeof o.message !== 'string') return null
  // Its parties' alone (当事者だけ, outbound-mail.md "Who reads a sent mail"): the sentence only, nothing to open.
  if (o.hidden === true) {
    return { messageId: null, by: null, byName: null, at: null, kind: o.kind as MailAlreadySent['kind'], message: o.message.slice(0, 300), hidden: true }
  }
  if (typeof o.messageId !== 'string' || !RECORD_ID.test(o.messageId) || typeof o.by !== 'string' || typeof o.at !== 'string') return null
  return {
    messageId: o.messageId, by: o.by, byName: typeof o.byName === 'string' ? o.byName : null, at: o.at,
    kind: o.kind as MailAlreadySent['kind'], message: o.message.slice(0, 300),
  }
}
const RECORD_ID = /^outbound_message-[0-9a-z]{6,32}$/

export function isContentHash(v: unknown): v is string {

  return typeof v === 'string' && CONTENT_HASH_RE.test(v)
}

/**
 * A mail draft with 「この内容で送る」. The app's card kind (app-card.ts). Mirrorable (とまり's 「頼んだこと」, stage 2c, owner
 * 2026-12-04 夜): the server's record is the one state — drawn outside its consultation the card reads the draft now
 * (`appCardMirroredElement`), a refusal reads it again; a send is claimed once in one transaction with the hash shown
 * (outbound-mail.md "Sending"; server/tests/integration/outbound-mail.test.ts 「two people pressing 「この内容で送る」 at the
 * same moment…」, 「…a double press sends exactly one mail」, 「the hash shown must be the current version's…」, 「a lost
 * answer: `unknown`…」, 「discarded during either await…」, 「once the send row is written, …a discard while it is
 * sending」); the card keeps no 「押した」 mark of its own.
 */
export const MAIL_DRAFT_CARD = appCardKind({ partType: MAIL_DRAFT_PART_TYPE, idPrefix: 'mail-draft', field: 'mailDrafts', read: readMailDraftCard, mirrorable: true })

/** A Slack send refused for the member's own permission — not given, or turned off by them: settled in Slack's settings. */
export const settledInSlackSettings = (code: string | null | undefined): boolean => code === 'SLACK_CONSENT_NEEDED' || code === 'SLACK_FEATURE_OFF'
