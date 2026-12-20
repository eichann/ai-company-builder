/**
 * 「任せる案」's words (client/shared/work-proposals.ts), kept apart from the card kind so the renderer loads them only with the
 * card (scripts/check-bundle-size.mjs). The app's words, never the AI's. Pure.
 */
export const WORK_PROPOSAL_WORDS = {
  heading: '任せる案（AI から）',
  lead: '押すまで、何も始まりません。［任せる］で、この内容があなたの任せた仕事になります。',
  title: '仕事',
  goal: '目的',
  inputs: '読むもの',
  noInputs: 'なし',
  doneWhen: '終わりの条件',
  due: '期限',
  noDue: 'なし',
  checker: '確かめる人',
  self: 'あなた',
  personReading: '（読み込み中）',
  unknownPerson: '（だれか確かめられませんでした。確かめられるまで任せられません）',
  reread: '読み直す',
  place: '動く場所',
  thisPcOnly: 'このPCにあるものを使うので、このPCだけで動きます。',
  press: '任せる',
  pressing: '任せています…',
  decline: 'やめる',
  declined: '任せないことにしました（何も作っていません）。',
  done: (line: string) => `任せました。${line}`,
} as const
