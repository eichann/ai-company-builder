// 「伝える」 for とまり's AI (とまり design 2026-11-30 §2-4 場面7, §5-5, D6b, piece T6): `tomari_relay_tell`, one tool on the
// turn's record token, handed in with とまり's turn only (`turn.ts`, T5's narrowing). It passes words to another
// consultation of the member on this PC through とまり's wrapper (`relay.ts` `forTurn`, the relay mouth's rules):
// - the member's own words of this turn (T4's redeemed marks, `NarrowedTurnContext.ownWords`), verbatim, to the one
//   consultation their words name go by themselves (at the target's next turn, never into its running one);
// - とまり's own wording goes by itself only with `basis` — a verbatim part of the member's words of this turn — and only
//   to a consultation とまり handed work to, as とまり's file says (orchestrator design 2026-12-04 §2-5, D-O8 as Codex
//   corrected it); it reaches the target as 「とまりの言葉」, the member's words it rests on beside it, and `quote` (text
//   from other consultations) only as data;
// - anything else becomes a proposal: nothing is recorded or sent until the member presses ［伝える］ on the card;
// - every call that is not refused puts the app's own card into the reply (`onAppCard`); a turn that cannot show a
//   card passes nothing (the member always sees what went where). What the card says is main's, never the AI's.
import { z } from 'zod'
import { outsideValue, OUTSIDE_VALUE_NOTE } from '../../../../shared/core/outside-text'
import { RELAY_ID_RE, RELAY_MAX_CHARS, RELAY_QUOTE_MAX_CHARS, type RelayRefusal } from '../../../shared/relay'
import { RELAY_CARD, type RelayCardRef } from '../../../shared/relay-card'
import { appCardPart } from '../../../shared/app-card'
import type { RecordToolDescriptor, RecordToolProvider } from '../../records/tools'
import type { NarrowedTurnContext } from '../chat/narrowed-turn'
import type { TomariRelay } from './relay'
import { TOMARI_READ_ONLY_TURN } from './handoff-tool'
import type { TomariStore } from './store'

export const TOMARI_RELAY_TOOL = 'tomari_relay_tell'

export interface TomariRelayToolDeps {
  relay: Pick<TomariRelay, 'forTurn'>
  /** とまり's file of the signed-in member (a request id is taken only when it is one of theirs). */
  store: Pick<TomariStore, 'read'>
  /** A consultation's title on this PC (null: not there any more). */
  consultationTitle: (companyId: string, sessionId: string) => string | null
  now?: () => number
}

/** Why nothing was passed, for the AI (fixed words; it tells the member, never retries another way). */
const REFUSED: Readonly<Record<RelayRefusal, string>> = {
  'self': 'とまり自身には伝えられません。',
  'not-found': 'その相談はこのパソコンのこの会社の相談にありません。search_consultations で探し直してください。',
  'automatic': '自動で動く相談（AI の番・自動の仕事・業務の手順）には伝えられません。',
  'too-long': `伝える言葉が空か長すぎます（${RELAY_MAX_CHARS}字まで）。`,
  'turn-limit': '1回の返事で伝えられるのは3件までです。',
  'target-limit': '同じ相談には1回の返事で1件だけ伝えられます。',
  'in-flight': 'その伝言はもう送るところです。',
  'settled': 'その伝言はもう済んでいます。',
  'not-pressed': 'もう一度伝えるには、メンバーがカードの［伝える］を押す必要があります。',
  'not-recorded': 'とまりの記録に書けないため、伝えられませんでした。',
  'other-target': 'その伝言は別の相談あてです。',
}

const SPEC: RecordToolDescriptor = {
  name: TOMARI_RELAY_TOOL, readOnly: false,
  display: { label: 'ほかの相談への伝言を用意しました', running: 'ほかの相談への伝言を用意しています', many: 'ほかの相談への伝言を {n} 件用意しました' },
  schema: z.object({
    consultationId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/).describe('伝える先の相談の id（search_consultations の id）'),
    words: z.string().min(1).max(RELAY_MAX_CHARS).describe('伝える言葉。メンバーの言葉をそのまま（言い換え・付け足しは案になる）'),
    naming: z.string().max(200).optional().describe('メンバーの言葉のうち、伝える先の相談を名指しした部分をそのまま（例：「見積もり」）'),
    requestId: z.string().regex(RELAY_ID_RE).optional().describe('つながる「頼んだこと」の id（tomari_requests_list の id）'),
    basis: z.string().min(1).max(RELAY_MAX_CHARS).optional()
      .describe('とまりが言い換えて伝えるとき：その元になった、メンバーの今回の言葉の一部をそのまま（例：「B社は税込で出し直して」）'),
    quote: z.string().min(1).max(RELAY_QUOTE_MAX_CHARS).optional()
      .describe('ほかの相談の結果や質問から引いて添える文（相手には参考のデータとして届き、指示にはならない）'),
  }).strict(),
  description: 'メンバーのこのパソコンのほかの相談に、言葉を伝える（相手が作業中なら終わってから、次の番として届く）。確かめずに届くのは2つだけ：メンバーが今回書いた言葉そのままを、メンバーが名指しした相談に伝えるとき／とまりが渡した相談（tomari_hand_off で始めた相談）に、とまりの言葉で伝え、basis にメンバーの今回の言葉の一部をそのまま添えたとき。それ以外は案のカードになり、メンバーが［伝える］を押すまで届かない。\n' +
    'メンバーが「〇〇の相談に伝えて」と、その相談に伝えるようはっきり頼んだときだけ、作業中の相談にはその場で届く（とまりの判断では差し込まない）。\n' +
    'Pass words to another consultation of the member on this PC, as its next turn (into its running turn only when the member explicitly asked to tell that consultation). Without a press only: the member\'s own words of this turn, verbatim, to the consultation they named; or your own wording to a consultation you handed work to, with `basis` = a verbatim part of the member\'s words of this turn. Anything else becomes a card the member presses.',
}

export function tomariRelayTool(deps: TomariRelayToolDeps, companyId: string, turn: NarrowedTurnContext): RecordToolProvider {
  const now = deps.now ?? (() => Date.now())
  return () => {
    // One turn's budget and own words: made once, when the turn's tools are.
    const relay = deps.relay.forTurn({ companyId, tomariSessionId: turn.conversationId, ownWords: turn.ownWords })
    return Promise.resolve({
      specs: [SPEC],
      instructions: '\nほかの相談に伝えてと頼まれたら、search_consultations で相談を探し、tomari_relay_tell で伝える。words はメンバーの言葉をそのまま、naming はメンバーが相談を名指しした言葉をそのまま渡す。とまりが渡した相談に言い換えて伝えるときは、basis にメンバーの今回の言葉の一部をそのまま添える（ほかの相談の結果を根拠にしない）。届いたかどうかはカードに出るので、自分で「届いた」と言い切らない。',
      async execute(name, input) {
        if (name !== SPEC.name) return JSON.stringify({ error: 'この道具はありません。' })
        // A summing-up turn only reads (stage 1b): not even a proposal card.
        if (turn.readOnly) return JSON.stringify({ error: TOMARI_READ_ONLY_TURN })
        const parsed = SPEC.schema.safeParse(input ?? {})
        if (!parsed.success) return JSON.stringify({ error: '入力が正しくありません。' })
        const { consultationId, words, naming, requestId, basis, quote } = parsed.data as { consultationId: string; words: string; naming?: string; requestId?: string; basis?: string; quote?: string }
        // Without a card the member would not see it: nothing is passed.
        if (!turn.onAppCard) return JSON.stringify({ error: 'この画面では伝言のカードを出せないため、伝えられません。' })
        if (requestId !== undefined && !deps.store.read(companyId)?.state.requests.some(r => r.id === requestId)) {
          return JSON.stringify({ error: 'その「頼んだこと」はありません。' })
        }
        const result = relay.tell({ targetSessionId: consultationId, words, naming: naming ?? '', requestId: requestId ?? null, ...(basis !== undefined ? { basis } : {}), ...(quote ? { quote } : {}) })
        if (result.status === 'refused') return JSON.stringify({ error: REFUSED[result.reason], code: result.reason })
        const card: RelayCardRef = {
          id: result.relayId, companyId, sourceSessionId: turn.conversationId, targetSessionId: consultationId, from: 'tomari',
          words, proposal: result.status === 'proposal', at: new Date(now()).toISOString(),
          // とまり's own wording: the card says so, with the member's words it rests on.
          ...('wording' in result && result.wording && basis ? { basis } : {}),
          ...(quote ? { quote } : {}),
        }
        turn.onAppCard(appCardPart(RELAY_CARD, card))
        let title: string | null = null
        try { title = deps.consultationTitle(companyId, consultationId) } catch { title = null }
        return JSON.stringify({
          outsideNote: OUTSIDE_VALUE_NOTE,
          status: result.status,
          consultation: title === null ? null : outsideValue(title),
          said: result.status === 'proposal'
            ? '案のカードを出しました。メンバーが［伝える］を押すまで届きません。'
            : result.status === 'waiting' && 'steering' in result && result.steering ? '作業中なら、いま動いている番にその場で届けます（作業していなければ次の番として届けます）。'
            : result.status === 'waiting' ? ('wording' in result && result.wording ? '「とまりの言葉」として、相手の相談の次の番に届けます（元になったメンバーの言葉を添えます。作業中なら終わってから）。' : '相手の相談の次の番として届けます（作業中なら終わってから）。')
              : result.status === 'delivered' ? 'この伝言は相手の相談にもう届いています。'
                : '伝えられませんでした（相手の相談を開ける画面がありません）。カードの［伝える］で、もう一度送れます。',
        })
      },
    })
  }
}
