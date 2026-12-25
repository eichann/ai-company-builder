/**
 * What is said about an outgoing message, by where it goes (channel) and what became of it (state) — the one place
 * (`.claude/rules/outbound-mail.md` "Words by channel and state"; consistency audit 2026-12-17 H01–H03). The server's
 * answers, the app's card and what the member's AI is told all read these, so a new channel is one more row here and
 * never inherits a mail's words (`client/tests/outbound-words.test.ts` walks every channel × state).
 */

/** Where it goes: a mail (Gmail), or a reply in a Slack thread. */
export const OUTBOUND_CHANNELS = ['email', 'slack'] as const
export type OutboundChannel = typeof OUTBOUND_CHANNELS[number]

export const OUTBOUND_STATES = ['draft', 'sent', 'unknown', 'discarded'] as const
export type OutboundMailState = typeof OUTBOUND_STATES[number]

interface ChannelWords {
  /** The message as the member calls it. */
  what: string
  /** What the AI is told the message is. */
  aiWhat: string
  /** Sent, as the card says it. */
  sent: string
  /** Nobody knows whether it went out: where the member looks. */
  unknown: string
  /** The body removed 30 days after it was sent: where a copy is still kept. */
  bodyGoneAfterSent: string
  /** Where the AI is told the member looks when the result is unknown. */
  aiWhereToCheck: string
  /** The line right above the send button. */
  confirm: string
}

export const OUTBOUND_CHANNEL_WORDS: Readonly<Record<OutboundChannel, ChannelWords>> = Object.freeze({
  email: {
    what: 'メール',
    aiWhat: 'mail',
    sent: 'メールを送りました。',
    unknown: '届いたか分かりません。Gmail の送信済みを確かめてください。',
    bodyGoneAfterSent: '本文は送ってから30日たったため、サーバーから消しました（Gmail の送信済みには残っています）。',
    aiWhereToCheck: 'Gmail\'s sent folder',
    confirm: '中身が変わっていないことを確かめて送ります。送ったメールは取り消せません。',
  },
  slack: {
    what: 'Slack の返事',
    aiWhat: 'Slack reply',
    sent: 'Slack に返事を送りました。',
    unknown: '届いたか分かりません。Slack のスレッドを確かめてください。',
    bodyGoneAfterSent: '本文は送ってから30日たったため、サーバーから消しました（Slack のスレッドには残っています）。',
    aiWhereToCheck: 'the Slack thread',
    confirm: '中身が変わっていないことを確かめて返します。Slack に送った返事は取り消せません。',
  },
})

/** The words of a first Slack message to one colleague: it answers nothing and has no thread to look at yet. */
export const CHAT_START_WORDS = Object.freeze({
  what: 'Slack のメッセージ',
  aiWhat: 'Slack message to a colleague',
  sent: 'Slack で送りました。',
  /** Without a name, never the address: a title outlives the text and the addresses. */
  title: (name: string | null) => `${name?.trim() || 'メンバー'}への Slack`,
  unknown: '届いたか分かりません。Slack で、この相手とのやりとりを確かめてください。',
  bodyGoneAfterSent: '本文は送ってから30日たったため、サーバーから消しました（Slack のやりとりには残っています）。',
  aiWhereToCheck: 'their Slack conversation with that colleague',
  confirm: '中身が変わっていないことを確かめて送ります。Slack に送ったメッセージは取り消せません。',
}) satisfies Readonly<ChannelWords & { title: (name: string | null) => string }>

/** What a message is by its place: a first Slack message has no 来た連絡 it answers. */
type Outgoing = { channel: OutboundChannel; interactionId: string | null }

/**
 * A message whose send must name whom it was shown to (`recipientsShown`): a first Slack message to one colleague, which
 * answers no 来た連絡. A screen that does not show that person cannot send it, on its own or in a set.
 */
export function sendNamesWhomShown(m: Outgoing): boolean {
  return m.channel === 'slack' && m.interactionId === null
}

/**
 * What the send of such a message names: the one colleague drawn from this very view, or null when there is not exactly
 * one to draw (then nothing may be pressed). Undefined: a message whose send names nobody.
 */
export function whomShown(m: Outgoing & { to: ReadonlyArray<{ email: string }>; cc: readonly unknown[] }): string[] | null | undefined {
  if (!sendNamesWhomShown(m)) return undefined
  return m.to.length === 1 && m.cc.length === 0 ? [m.to[0].email] : null
}

/** A send that did not name them: an app that cannot show whom it goes to. */
export const CHAT_NOT_SHOWN_TEXT = 'お使いのアプリでは、だれに送るかを表示できません。アプリを新しくして、相手を確かめてから送ってください。何も送っていません。'

/** The send named exactly this person (`given`: the request's `recipientsShown`, as it came). */
export function namesWhomShown(given: unknown, email: string): boolean {
  return Array.isArray(given) && given.length === 1 && given[0] === email
}

/** An earlier message to the same colleague about the same やること, as a draft's view carries it (`OutboundMailView.earlierToSame`). */
export interface EarlierToSame {
  /** The send it names: what the press says it was shown. */
  sendId: string
  /** Its record (［開く］). */
  messageId: string
  message: string
}

/**
 * What the send of a first message to a colleague says it was shown of an earlier one: that send, or null when the card
 * showed none. Undefined: a message whose send says nothing of it.
 */
export function earlierShown(m: Outgoing & { earlierToSame?: EarlierToSame }): string | null | undefined {
  return sendNamesWhomShown(m) ? m.earlierToSame?.sendId ?? null : undefined
}

/**
 * Why a press does not go: the newest earlier message (`newest`) is not the one its card showed (`given`: the request's
 * `earlierShown`, as it came; absent from an app that shows none). Null: it goes.
 */
export function earlierNotShownText(newest: EarlierToSame | null | undefined, given: unknown): string | null {
  if (!newest || given === newest.sendId) return null
  return given === undefined
    ? `${newest.message}。お使いのアプリでは、それを表示できません。アプリを新しくして、確かめてから送ってください。何も送っていません。`
    : `${newest.message}。確かめてから、もう一度押してください。何も送っていません。`
}

/** The words of a message, by what it is: the one way to them (a first Slack message never says 「返事」 or 「スレッド」). */
export function outboundWords(m: Outgoing): Readonly<ChannelWords> {
  return sendNamesWhomShown(m) ? CHAT_START_WORDS : OUTBOUND_CHANNEL_WORDS[m.channel]
}

/**
 * The card's line for a send whose result is unknown: its sender checks where it went (`unknown`); anyone else who may
 * read it is told only that its sender checks — never sent to look in a Gmail or a thread that is not theirs.
 */
export function unknownText(m: Outgoing, byMe: boolean): string {
  return byMe ? outboundWords(m).unknown : '届いたか分かりません（送った人が確かめます）。'
}

/**
 * The card's line where the body was (it is kept 30 days after the mail was finished: sent or discarded). A draft or a
 * send whose result is unknown keeps its body, so their line names no rule (a neutral sentence, never 「送ってから」).
 */
export function bodyGoneText(m: Outgoing, state: OutboundMailState): string {
  if (state === 'sent') return outboundWords(m).bodyGoneAfterSent
  if (state === 'discarded') return '本文は、捨ててから30日たったため、サーバーから消しました。'
  return '保存の期間を過ぎたため、本文をサーバーから消しました。'
}

/**
 * What the member's AI is told about a message, by its state as it is for this member — `byMe`: the member started it
 * themselves; a colleague's sent mail the member may read is never told as the member's own (audit H01). `how`: shown
 * again (`mail_draft_show`) or made / changed / reused by a tool (`mail_draft_create` / `mail_draft_update`: a reused
 * meeting mail or a file update can answer one that already went, so the state decides there too).
 */
export function mailToAiText(m: Outgoing & { state: OutboundMailState; byMe?: boolean; from: string }, how: 'shown' | 'made'): string {
  const mine = m.byMe === true // absent → never claimed as the member's own
  const w = outboundWords(m)
  const head = how === 'shown' ? 'Shown again to the member as a new card here; nothing was changed.' : 'Shown to the member as a card.'
  const who = mine ? 'The member' : `Another member of the company (from ${m.from}), not this member,`
  switch (m.state) {
    case 'draft':
      return `${head} It is NOT sent: only the member sends it, from the card (「この内容で送る」). Never say it was sent. ${how === 'shown' ? 'Change it only if the member asks (mail_draft_update with this version as expectedVersion).' : 'To change it, call mail_draft_update with this version as expectedVersion.'}`
    case 'sent':
      return `${head} ${who} sent this ${w.aiWhat} earlier.${mine ? '' : ' Never say this member sent it.'}`
    case 'unknown':
      return mine
        ? `${head} Whether this ${w.aiWhat} arrived is unknown: the member checks ${w.aiWhereToCheck} and answers on the card. Do not send or redraft it unless asked.`
        : `${head} ${who} tried to send this ${w.aiWhat}; whether it arrived is unknown (that member checks ${w.aiWhereToCheck}). Never say this member sent it.`
    case 'discarded':
      return `${head} This ${w.aiWhat} was discarded; it cannot be sent.`
  }
}
