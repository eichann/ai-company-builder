/**
 * 「渡す案」's words (client/shared/hand-proposals.ts), kept apart from the card kind so the renderer loads them only with the
 * card (scripts/check-bundle-size.mjs). The app's words, never the AI's. Pure.
 */
export const HAND_PROPOSAL_WORDS = {
  heading: '渡す案（AI から）',
  lead: '押すまで、だれにも届きません。［渡す］で、あなたの操作としてこの記録が相手に渡ります。',
  record: '記録',
  recordReading: '（読み込み中）',
  recordGone: '（見つかりません）',
  recordUnread: '（読み込めませんでした）',
  reread: '読み直す',
  what: 'すること',
  person: '相手',
  personReading: '（読み込み中）',
  personGone: '（この人はいま会社のメンバーにいません）',
  unknownPerson: 'この人に渡せるか確かめられませんでした。何もしていません。',
  note: 'ひとこと',
  editNote: 'ひとことを直す',
  noNote: 'なし',
  open: '記録を開く',
  press: '渡す',
  pressing: '渡しています…',
  decline: 'やめる',
  done: (name: string, label: string) => `${name}さんに「${label}」をしました。`,
  declined: '渡さないことにしました（何も変えていません）。',
  changed: 'この案のあと、記録が変わりました。何もしていません。記録を開いて確かめてから、もう一度頼んでください。',
  gone: '記録が見つかりません（消えたか、見られなくなっています）。何もしていません。',
  self: '相手があなた自身になっています。何もしていません。',
  noteNeeded: 'この操作には、ひとことが要ります。ひとことを書いてから押してください。',
} as const
