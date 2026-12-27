/** 「人に聞いて続ける」: the tool a business plugin's own run asks a colleague with, and when (electron/features/ai-turns/ask-person.ts). Pure. */
export const ASK_PERSON_TOOL = 'ask_person'

/** When to ask: the one copy, in the first message and in the tool's own words. Only what is in a person's head (owner decision 2026-12-27): what is
 * written the AI finds itself, and what it may not read stays unread — nobody is asked to copy it out; whether to show it is its owner's to decide. */
export const WHEN_TO_ASK = '聞くのは、どこにも書かれていない、その人の記憶・見立て・判断だけ。書かれている物は自分で探す。見られない資料は中身を聞かず、見せてよいかを持ち主に決めてもらうよう、最後のお願いに書く。空欄のまま渡せる物も、聞かずに空欄にして、そこに書く。'
/** What comes before asking. */
export const DO_FIRST = '聞くとこの回は終わるので、答えがなくても作れる物は、先に作る。'

/** What its person is asked when the turn after a question, answered or taken back, left the work where it was, by whether that turn made or changed a
 * record. No record is not nothing: a file it made is not seen here, so `unseen` claims neither. Also read by a stand-in, who is not shown the AI's last words. */
export const WENT_BACK = {
  unseen: '続きの回は終わりましたが、仕事が終わったかは確かめられませんでした。仕事のようすを確かめて、足りないことがあれば書いてください',
  made: '続きは済ませましたが、仕事はまだ終わっていません。作った物を確かめて、足りないことがあれば書いてください',
} as const
/** Whether a question is one of those: what is missing is in the AI's last words, so its card opens with them in sight. */
export const wentBack = (question: string): boolean => (Object.values(WENT_BACK) as string[]).includes(question)

/** In the first message of a run that may ask; one that may not has the other. */
export const missingRule = (mayAsk: boolean): string => (mayAsk
  ? `- 使えるのはこの手順の道具だけです。使えない道具や足りない情報があっても止まらず、最後に私へのお願いとしてまとめてください。\n- 人に聞く（${ASK_PERSON_TOOL}）：${WHEN_TO_ASK}${DO_FIRST}`
  : '- 使えるのはこの手順の道具だけです。使えない道具や足りない情報があっても止まらず、最後に私へのお願いとしてまとめてください。')
