/** 「人に聞いて続ける」: the tool a business plugin's own run asks a colleague with, and when (electron/features/ai-turns/ask-person.ts). Pure. */
export const ASK_PERSON_TOOL = 'ask_person'

/** When to ask: the one copy, in the first message and in the tool's own words. */
export const WHEN_TO_ASK = '探しても分からず、その答えで作る物の中身が変わる時だけ聞く。空欄のまま渡せて、あとで1か所埋めれば済む物は、聞かずに空欄にして、最後のお願いに書く。'
/** What comes before asking. */
export const DO_FIRST = '聞くとこの回は終わるので、答えがなくても作れる物は、先に作る。'

/** What its person is asked when the turn after an answer left the work where it was, by whether that turn made anything. */
export const WENT_BACK = {
  stuck: '答えは来ましたが、続きを進められませんでした。どうするか、分かったことを書いてください',
  made: '続きは済ませましたが、仕事はまだ終わっていません。作った物を確かめて、足りないことがあれば書いてください',
} as const

/** In the first message of a run that may ask; one that may not has the other. */
export const missingRule = (mayAsk: boolean): string => (mayAsk
  ? `- 使えるのはこの手順の道具だけです。使えない道具や足りない情報があっても止まらず、最後に私へのお願いとしてまとめてください。\n- 人に聞く（${ASK_PERSON_TOOL}）：${WHEN_TO_ASK}${DO_FIRST}`
  : '- 使えるのはこの手順の道具だけです。使えない道具や足りない情報があっても止まらず、最後に私へのお願いとしてまとめてください。')
