/**
 * DEMO ONLY (法人営業の画面の見本, 2026-12-17). The fake outside world the corporate-sales screen
 * demo runs on: the company's records (deals, meetings, mails, やること, decisions), a fake CRM
 * (stands in for the connector) and a fake 係数表 (coefficient sheet), all in memory, with
 * fictional companies and people only. Nothing here talks to a server or the network.
 *
 * `advance()` plays today's plugin job one step at a time:
 *   0 朝 → 1 議事録が届く (the meeting is being read) → 2 AI が読み、書いた (automatic writes,
 *   approval requests for money and stage, the proposal draft) → 3 承認する人が金額を承認 (only
 *   if nobody pressed 承認 on the card yet).
 * Every change bumps `seq` and wakes `waitForChange` (the demo's change notifications).
 */

export const STAGES = [
  { key: 'first_meeting', label: '初回面談' },
  { key: 'proposal', label: '提案' },
  { key: 'quote', label: '見積' },
  { key: 'final', label: '最終調整' },
  { key: 'contract_sent', label: '契約書送付' },
  { key: 'won', label: '受注' },
] as const
export type StageKey = typeof STAGES[number]['key']
export const stageLabel = (k: string) => STAGES.find(s => s.key === k)?.label ?? k
export const CONFIDENCE_LABEL: Record<string, string> = { a: 'A（高）', b: 'B（中）', c: 'C（低）' }
/** The coefficient sheet's factor per 確度 (a company's own table; fictional values). */
export const COEFFICIENT: Record<string, number> = { a: 0.8, b: 0.5, c: 0.2 }
/** The plugin's company setting 「承認が要る金額」 (corporate-sales `settings.approval_amount`). */
export const APPROVAL_AMOUNT = 1_000_000

export const PEOPLE: Record<string, string> = { 'u-tamura': '田村', 'u-ogawa': '小川', 'u-ishii': '石井', 'u-mori': '森' }
/** Who looks at the screen in the demo: the 担当 田村さん. 森さん is 承認する人（営業）. */
export const VIEWER = 'u-tamura'
export const APPROVER = 'u-mori'

export interface Deal {
  id: string
  title: string
  customer: string
  stage: StageKey
  confidence: 'a' | 'b' | 'c'
  amount: number
  closeDate: string
  nextStep: string
  nextMeeting: string | null
  assignee: string
  version: number
  updatedAt: string
}

export type LinkedKind = 'meeting' | 'mail' | 'task' | 'decision'
export interface LinkedRecord {
  id: string
  kind: LinkedKind
  title: string
  /** Plain words of its state (「読み終えた」「下書き」「あなたの番」…). */
  stateLabel: string
  at: string
  summary: string
  /** Made by the AI in this job (shown with a mark). */
  byAi?: boolean
}

export type WriteTarget = 'crm' | 'sheet'
export type WriteState = 'written' | 'awaiting' | 'approved' | 'sent_back'
export interface WriteLine {
  id: string
  target: WriteTarget
  field: string
  before: string
  after: string
  state: WriteState
  approvalId?: string
  /** Why it waits / was written (the reason the AI gave, short). */
  why: string
}

export interface Activity {
  id: string
  at: string
  dealId: string
  what: string
  why: string
  /** Words of the minutes it rests on. */
  quote?: string
  meetingId?: string
  writes: string[]
  /** A file the step made, linked to the deal (the proposal draft). */
  deliverable?: string
}

export interface Slide { heading: string; message: string; bullets: string[]; note?: string }
export interface ProposalDeck {
  id: string
  dealId: string
  title: string
  path: string
  madeAt: string
  why: string
  check: string[]
  slides: Slide[]
}

export interface ApprovalState {
  id: string
  dealId: string
  field: 'amount' | 'stage'
  label: string
  before: number | string
  after: number | string
  beforeShown: string
  afterShown: string
  reason: string
  quote: string
  state: 'pending' | 'approved' | 'sent_back'
  note: string | null
  createdAt: string
  decidedAt: string | null
}

const yen = (n: number) => `${n.toLocaleString('ja-JP')}円`
export const shownYen = yen

const MINATO = 'deal-minato0001'
const MEETING = 'meeting-minato1217'
const T0 = '2026-12-17T09:00:00.000Z'

function initialDeals(): Deal[] {
  const d = (id: string, title: string, customer: string, stage: StageKey, confidence: Deal['confidence'], amount: number, closeDate: string, nextStep: string, nextMeeting: string | null, assignee: string): Deal =>
    ({ id, title, customer, stage, confidence, amount, closeDate, nextStep, nextMeeting, assignee, version: 3, updatedAt: id === MINATO ? '2026-12-16T08:00:00.000Z' : '2026-12-15T01:00:00.000Z' })
  return [
    d(MINATO, 'みなと精機 生成AI研修の導入', 'みなと精機', 'proposal', 'c', 800_000, '2027-02-26', '12/17 の定例で研修の範囲を聞く', '2027-01-12', 'u-tamura'),
    d('deal-aoba00001', '青葉ロジスティクス 配車業務の自動化', '青葉ロジスティクス', 'first_meeting', 'c', 1_200_000, '2027-03-31', '現場の配車表を見せてもらう', '2026-12-22', 'u-ogawa'),
    d('deal-hokuto0001', '北斗フーズ 店舗マニュアルの整備', '北斗フーズ', 'first_meeting', 'c', 500_000, '2027-03-15', '店舗数と担当者を聞く', null, 'u-ishii'),
    d('deal-sakura0001', 'さくら工房 社内問い合わせ窓口', 'さくら工房', 'proposal', 'b', 1_500_000, '2027-01-29', '提案書を送る（小川）', '2026-12-24', 'u-ogawa'),
    d('deal-kaede00001', 'かえで不動産 営業資料の作成支援', 'かえで不動産', 'quote', 'b', 2_400_000, '2027-01-22', '見積の返事を待つ', '2026-12-26', 'u-tamura'),
    d('deal-tsukimi001', 'つきみ製菓 品質記録のデジタル化', 'つきみ製菓', 'final', 'a', 3_200_000, '2026-12-28', '契約の条件をそろえる', '2026-12-21', 'u-ishii'),
    d('deal-hikari0001', 'ひかり電設 新人研修', 'ひかり電設', 'contract_sent', 'a', 900_000, '2026-12-25', '契約書の返送を待つ', null, 'u-tamura'),
    d('deal-nagisa0001', 'なぎさ観光 予約対応の AI 化', 'なぎさ観光', 'won', 'a', 1_100_000, '2026-12-10', '導入の日程を決める', null, 'u-ogawa'),
  ]
}

function initialLinked(): Record<string, LinkedRecord[]> {
  return {
    [MINATO]: [
      { id: 'meeting-minato1203', kind: 'meeting', title: '12/3 みなと精機 初回の打ち合わせ', stateLabel: '読み終えた', at: '2026-12-03T05:00:00.000Z', summary: '製造部 20名で研修を試したい。予算は来期。' },
      { id: 'mail-minato1204a', kind: 'mail', title: '12/3 のお礼と資料の送付', stateLabel: '送った', at: '2026-12-04T00:30:00.000Z', summary: '会社紹介と研修の進め方を送付' },
      { id: 'task-minato1205a', kind: 'task', title: '研修の進め方の資料をそろえる', stateLabel: '終わった', at: '2026-12-05T08:00:00.000Z', summary: '' },
    ],
  }
}

/** The fictional minutes of 12/17 (what the AI reads). */
export const MINUTES = {
  id: MEETING,
  title: '12/17 みなと精機 定例（2回目）',
  people: 'みなと精機：山岸部長（製造部）、川端さん（人事）／当社：田村',
  lines: [
    '山岸：製造部だけでなく、品質管理と購買にも広げたい。3部署で 60名くらいになる。',
    '川端：予算は 180万円くらいまでなら、来期の頭で取れると思う。',
    '山岸：始めるなら 3月から。2月の終わりまでには決めたい。',
    '山岸：次回は経営会議に出せる形で、提案を見せてほしい。現場の効果が分かる例があるとよい。',
    '田村：年明けに 60名・3部署で見積と提案書をお送りします。',
  ],
}

export function createWorld() {
  let step = 0
  let seq = 1
  const deals = initialDeals()
  const linked = initialLinked()
  const writes: Record<string, WriteLine[]> = {}
  const activities: Activity[] = []
  const decks: ProposalDeck[] = []
  const approvals: ApprovalState[] = []
  /** The coefficient sheet: one row per deal (fictional columns). */
  const sheet: Record<string, { month: string; amount: number; coefficient: number }> = Object.fromEntries(
    deals.filter(d => d.stage !== 'won').map(d => [d.id, { month: d.closeDate.slice(0, 7), amount: d.amount, coefficient: COEFFICIENT[d.confidence] }]),
  )
  let banner: { kind: 'arrived' | 'read'; text: string } | null = null
  const waiters: Array<() => void> = []

  const now = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString()
  const changed = () => { seq += 1; waiters.splice(0).forEach(w => w()) }
  const deal = (id: string) => deals.find(d => d.id === id) ?? null

  function addWrite(dealId: string, line: Omit<WriteLine, 'id'>): string {
    const list = writes[dealId] ?? (writes[dealId] = [])
    const id = `w${list.length + 1}`
    list.push({ id, ...line })
    return id
  }

  function minutesArrive() {
    const list = linked[MINATO]
    list.unshift({ id: MEETING, kind: 'meeting', title: MINUTES.title, stateLabel: 'AI が読んでいます', at: now(0), summary: '議事録が届きました（Google Meet の記録から）' })
    banner = { kind: 'arrived', text: `「${MINUTES.title}」の議事録が届きました。AI が読んでいます。` }
  }

  function aiReads() {
    const d = deal(MINATO)!
    const m = linked[MINATO].find(r => r.id === MEETING)!
    m.stateLabel = '読み終えた'
    m.summary = '3部署・60名に広げたい。予算は 180万円まで。3月開始、2月末までに決定。次回は経営会議向けの提案を。'
    const at = now(4)
    // Automatic writes (the plugin's field policy: 確度・次のアクション・受注予定日・商談の記録 are automatic).
    const w1 = addWrite(MINATO, { target: 'crm', field: '確度', before: CONFIDENCE_LABEL[d.confidence], after: CONFIDENCE_LABEL.b, state: 'written', why: '予算と時期の目安が先方から出たため' })
    const w2 = addWrite(MINATO, { target: 'crm', field: '次のアクション', before: d.nextStep, after: '1/8 までに 60名・3部署の見積と提案書を送る（田村）', state: 'written', why: '田村さんが会議で約束したため' })
    const w4 = addWrite(MINATO, { target: 'crm', field: '商談の記録', before: '—', after: '12/17 定例（2回目）の要点を記録', state: 'written', why: '商談の記録は自動で残す設定のため' })
    d.confidence = 'b'
    d.nextStep = '1/8 までに 60名・3部署の見積と提案書を送る（田村）'
    d.version += 1
    d.updatedAt = at
    // The coefficient sheet (automatic lines).
    const row = sheet[MINATO]
    const s1 = addWrite(MINATO, { target: 'sheet', field: '係数', before: String(row.coefficient), after: String(COEFFICIENT.b), state: 'written', why: '確度が B になったため（係数表の決まり）' })
    const s2 = addWrite(MINATO, { target: 'sheet', field: '計上月', before: row.month, after: '2027-03', state: 'written', why: '「始めるなら 3月から」のため' })
    row.coefficient = COEFFICIENT.b
    row.month = '2027-03'
    // Gated: money (≥ 承認が要る金額) and the stage (this company keeps the stage under approval).
    const a1 = request(MINATO, 'amount', '金額', d.amount, 1_800_000, yen(d.amount), yen(1_800_000), '3部署・60名に広がり、先方の予算の目安が 180万円のため', '予算は 180万円くらいまでなら、来期の頭で取れると思う。', at)
    const a2 = request(MINATO, 'stage', '段階', d.stage, 'quote', stageLabel(d.stage), stageLabel('quote'), '次は見積を出すことで先方と合意したため', '年明けに 60名・3部署で見積と提案書をお送りします。', at)
    const g1 = addWrite(MINATO, { target: 'crm', field: '金額', before: yen(d.amount), after: yen(1_800_000), state: 'awaiting', approvalId: a1, why: `${yen(APPROVAL_AMOUNT)}以上の金額は承認が要るため` })
    const g2 = addWrite(MINATO, { target: 'crm', field: '段階', before: stageLabel(d.stage), after: stageLabel('quote'), state: 'awaiting', approvalId: a2, why: 'この会社では段階の変更に承認が要るため' })
    const s3 = addWrite(MINATO, { target: 'sheet', field: '金額', before: yen(row.amount), after: yen(1_800_000), state: 'awaiting', approvalId: a1, why: '金額の承認が下りたら係数表にも書きます' })
    // What the meeting made: a やること, a decision draft, a mail draft (sending stays a person's).
    linked[MINATO].unshift(
      { id: 'task-minato1217a', kind: 'task', title: '見積の前提（60名・3部署）を川端さんに確かめる', stateLabel: 'あなたの番', at, summary: '期限 12/24・田村', byAi: true },
      { id: 'decision-minato1217', kind: 'decision', title: '研修の対象を 3部署に広げて見積を出す', stateLabel: '確かめ待ち', at, summary: '議事録から AI が書き起こし。田村さんが確かめると決まります。', byAi: true },
      { id: 'mail-minato1217d', kind: 'mail', title: '12/17 のお礼と次回の確認（下書き）', stateLabel: '下書き・送るのは田村さん', at, summary: '山岸部長・川端さん宛て', byAi: true },
    )
    d.nextMeeting = '2027-01-12'
    // The proposal draft: the minutes ask for one for the next meeting.
    const deck = minatoDeck(at)
    decks.push(deck)
    activities.unshift(
      { id: 'act-1', at, dealId: MINATO, what: '議事録を読み、確度・次のアクション・商談の記録を書きました', why: '先方が予算（180万円まで）と時期（3月開始・2月末までに決定）を話したため。受注予定日は話と合っているので変えていません', quote: MINUTES.lines[1], meetingId: MEETING, writes: [w1, w2, w4] },
      { id: 'act-2', at, dealId: MINATO, what: '係数表の係数と計上月を直しました', why: '確度が B になり、開始が 3月になったため', quote: MINUTES.lines[2], meetingId: MEETING, writes: [s1, s2] },
      { id: 'act-3', at, dealId: MINATO, what: '金額と段階は、承認のお願いを出しました（森さん）', why: `金額が ${yen(APPROVAL_AMOUNT)}以上・段階の変更は承認が要るため`, quote: MINUTES.lines[0], meetingId: MEETING, writes: [g1, g2, s3] },
      { id: 'act-4', at, dealId: MINATO, what: '次の商談の提案書のたたき台を作りました（6枚）', why: '「次回は経営会議に出せる形で提案を」と先方が話したため', quote: MINUTES.lines[3], meetingId: MEETING, writes: [], deliverable: deck.path },
    )
    banner = { kind: 'read', text: `AI が「${MINUTES.title}」を読み、案件に書きました。承認のお願いが 2件あります。` }
  }

  function request(dealId: string, field: ApprovalState['field'], label: string, before: number | string, after: number | string, beforeShown: string, afterShown: string, reason: string, quote: string, at: string): string {
    const id = `approval-minato${field === 'amount' ? '01' : '02'}`
    approvals.push({ id, dealId, field, label, before, after, beforeShown, afterShown, reason, quote, state: 'pending', note: null, createdAt: at, decidedAt: null })
    return id
  }

  /** 承認する人 decided on the core's card (the demo's stand-in for the server's approval). */
  function decide(approvalId: string, approve: boolean, note: string): ApprovalState | null {
    const a = approvals.find(x => x.id === approvalId)
    if (!a || a.state !== 'pending') return a ?? null
    a.state = approve ? 'approved' : 'sent_back'
    a.note = note
    a.decidedAt = now(step >= 3 ? 40 : 25)
    const d = deal(a.dealId)!
    for (const w of writes[a.dealId] ?? []) if (w.approvalId === a.id) w.state = approve ? 'approved' : 'sent_back'
    if (approve) {
      if (a.field === 'amount') { d.amount = a.after as number; sheet[a.dealId].amount = a.after as number }
      if (a.field === 'stage') d.stage = a.after as StageKey
      d.version += 1
      d.updatedAt = a.decidedAt
    }
    // The story's step 「森さんが金額を承認」 is done once the card decided the amount.
    if (a.field === 'amount' && step === 2) step = 3
    const left = approvals.filter(x => x.state === 'pending').length
    banner = { kind: 'read', text: `${PEOPLE[APPROVER]}さんが${a.label}を${approve ? '承認しました' : '差し戻しました'}。${left > 0 ? `承認待ちはあと ${left}件です。` : '承認待ちはありません。'}` }
    activities.unshift({ id: `act-${activities.length + 1}`, at: a.decidedAt, dealId: a.dealId, what: `${PEOPLE[APPROVER]}さんが${a.label}を${approve ? '承認しました' : '差し戻しました'}`, why: note, writes: (writes[a.dealId] ?? []).filter(w => w.approvalId === a.id).map(w => w.id) })
    changed()
    return a
  }

  return {
    get step() { return step },
    get seq() { return seq },
    get banner() { return banner },
    deals: () => deals,
    deal,
    linked: (id: string) => linked[id] ?? [],
    writes: (id: string) => writes[id] ?? [],
    activities: (id: string) => activities.filter(a => a.dealId === id),
    decks: (id: string) => decks.filter(d => d.dealId === id),
    deck: (id: string) => decks.find(d => d.id === id) ?? null,
    approvals: (dealId?: string) => approvals.filter(a => !dealId || a.dealId === dealId),
    approval: (id: string) => approvals.find(a => a.id === id) ?? null,
    sheetRow: (id: string) => sheet[id] ?? null,
    decide,
    /** One step of the story; false at the end. */
    advance(): boolean {
      if (step === 0) minutesArrive()
      else if (step === 1) aiReads()
      else if (step === 2) {
        const pending = approvals.find(a => a.field === 'amount' && a.state === 'pending')
        if (pending) decide(pending.id, true, '先方の予算の目安と人数から妥当。見積で内訳を見せてください。')
      } else return false
      step += 1
      changed()
      return true
    },
    /** The demo's change notification: resolves at the next change after `since` (or at once). */
    waitForChange(since: number, timeoutMs = 25_000): Promise<number> {
      if (seq > since) return Promise.resolve(seq)
      return new Promise(resolve => {
        const done = () => { clearTimeout(timer); resolve(seq) }
        const timer = setTimeout(() => { const i = waiters.indexOf(done); if (i >= 0) waiters.splice(i, 1); resolve(seq) }, timeoutMs)
        waiters.push(done)
      })
    },
    dismissBanner() { banner = null; changed() },
  }
}
export type World = ReturnType<typeof createWorld>

function minatoDeck(at: string): ProposalDeck {
  return {
    id: 'deck-minato0001',
    dealId: MINATO,
    title: 'みなと精機さま 生成AI研修のご提案（たたき台）',
    path: '営業部/提案書/みなと精機/2026-12-17_生成AI研修のご提案_たたき台.html',
    madeAt: at,
    why: '「次回は経営会議に出せる形で提案を見せてほしい」（12/17 定例）',
    check: ['人数 60名は会議での目安です。見積の前に川端さんに確かめてください。', '費用は承認待ちの金額（180万円）で仮に置いています。', '効果の例は似た案件から。社名は出していません。'],
    slides: [
      { heading: 'みなと精機さま 生成AI研修のご提案', message: '3部署・60名で、3月から現場の仕事に AI を取り入れる', bullets: ['経営会議ご説明用（たたき台）', '2027年1月 当社営業部'], note: '表紙' },
      { heading: 'いまの状況と課題', message: '製造部の試行を、品質管理と購買にも広げたい', bullets: ['製造部で 20名の試行を検討中（12/3）', '品質管理・購買でも記録と問い合わせの手間が大きい', '【要確認】各部署の人数の内訳'], note: '12/17 定例の山岸部長の発言から' },
      { heading: '目指す姿', message: '3か月で「毎日の記録と報告」に AI を使う人を 60名に', bullets: ['日報・品質記録の下書きを AI で', '購買の問い合わせ対応を短く', '部署ごとに使い方の担当を置く'] },
      { heading: '提案の内容', message: '部署ごとの実習 + 共通の基礎、の 2段で進める', bullets: ['共通の基礎（全員・2時間 × 2回）', '部署ごとの実習（各部署・3時間 × 2回）', '使い方の相談窓口（3か月）'] },
      { heading: '進め方の日程', message: '2月末に決定、3月から 3か月', bullets: ['1/12 経営会議でご説明', '2月末 ご決定', '3月〜5月 研修と相談窓口', '6月 ふりかえり'] },
      { heading: '費用と次のアクション', message: '総額 180万円（税別）【承認待ち】', bullets: ['共通の基礎 60万円・部署ごとの実習 90万円・相談窓口 30万円', '1/8 までに見積をお送りします（田村）', '【要確認】予算の取り方（来期の頭）'] },
    ],
  }
}
