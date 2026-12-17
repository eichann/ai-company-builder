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
}

export const OUTBOUND_CHANNEL_WORDS: Readonly<Record<OutboundChannel, ChannelWords>> = Object.freeze({
  email: {
    what: 'メール',
    aiWhat: 'mail',
    sent: 'メールを送りました。',
    unknown: '届いたか分かりません。Gmail の送信済みを確かめてください。',
    bodyGoneAfterSent: '本文は送ってから30日たったため、サーバーから消しました（Gmail の送信済みには残っています）。',
    aiWhereToCheck: 'Gmail\'s sent folder',
  },
  slack: {
    what: 'Slack の返事',
    aiWhat: 'Slack reply',
    sent: 'Slack に返事を送りました。',
    unknown: '届いたか分かりません。Slack のスレッドを確かめてください。',
    bodyGoneAfterSent: '本文は送ってから30日たったため、サーバーから消しました（Slack のスレッドには残っています）。',
    aiWhereToCheck: 'the Slack thread',
  },
})

/**
 * The card's line where the body was (it is kept 30 days after the mail was finished: sent or discarded). A draft or a
 * send whose result is unknown keeps its body, so their line names no rule (a neutral sentence, never 「送ってから」).
 */
export function bodyGoneText(channel: OutboundChannel, state: OutboundMailState): string {
  if (state === 'sent') return OUTBOUND_CHANNEL_WORDS[channel].bodyGoneAfterSent
  if (state === 'discarded') return '本文は、捨ててから30日たったため、サーバーから消しました。'
  return '保存の期間を過ぎたため、本文をサーバーから消しました。'
}

/**
 * What the member's AI is told about a message it showed again (`mail_draft_show`): its state as it is for this
 * member — `byMe`: the member started it themselves; a colleague's sent mail the member may read is never told as the
 * member's own (audit H01).
 */
export function shownToAiText(m: { channel: OutboundChannel; state: OutboundMailState; byMe: boolean; from: string }): string {
  const w = OUTBOUND_CHANNEL_WORDS[m.channel]
  const head = 'Shown again to the member as a new card here; nothing was changed.'
  const who = m.byMe ? 'The member' : `Another member of the company (from ${m.from}), not this member,`
  switch (m.state) {
    case 'draft':
      return `${head} It is NOT sent: only the member sends it, from the card (「確かめて送る」). Never say it was sent. Change it only if the member asks (mail_draft_update with this version as expectedVersion).`
    case 'sent':
      return `${head} ${who} sent this ${w.aiWhat} earlier.${m.byMe ? '' : ' Never say this member sent it.'}`
    case 'unknown':
      return m.byMe
        ? `${head} Whether this ${w.aiWhat} arrived is unknown: the member checks ${w.aiWhereToCheck} and answers on the card. Do not send or redraft it unless asked.`
        : `${head} ${who} tried to send this ${w.aiWhat}; whether it arrived is unknown (that member checks ${w.aiWhereToCheck}). Never say this member sent it.`
    case 'discarded':
      return `${head} This ${w.aiWhat} was discarded; it cannot be sent.`
  }
}
