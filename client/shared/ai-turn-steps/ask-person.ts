/** 「人に聞いて続ける」: the tool a business plugin's own run asks a colleague with, and when (electron/features/ai-turns/ask-person.ts). Pure. */
export const ASK_PERSON_TOOL = 'ask_person'

/** In the first message of a run that may ask; one that may not has the other. */
export const missingRule = (mayAsk: boolean): string => (mayAsk
  ? `- 使えるのはこの手順の道具だけです。手順の中で探しても分からず、間違えると先の仕事が無駄になることだけ、${ASK_PERSON_TOOL} で1つ聞いてください（聞くと、この回は終わります。その前に、答えがなくても進められる所を済ませてください）。使えない道具や、小さな不足では止まらず、最後に私へのお願いとしてまとめてください。`
  : '- 使えるのはこの手順の道具だけです。使えない道具や足りない情報があっても止まらず、最後に私へのお願いとしてまとめてください。')
