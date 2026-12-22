/**
 * DEMO ONLY (「ACBでできること・これから」プラグインの見本, owner 2026-12-17). The fake world the demo runs on: the
 * plugin's four record types — できること (`ability`), これから (`plan_item`), リクエスト (`wish`), 最近入ったこと
 * (`weekly_news`) — in memory. These records are the source of truth in ACB (社内だけ・法律の保存なし・お金を確定しない):
 * no outside system, no copies. Items are today's real ACB features in plain words; people are fictional.
 *
 * `advance()` plays the story one step at a time (STORY in roadmap-demo.tsx):
 *   0 できること → 1 これから → 2 リクエストを書く → 3 AI が整理した・私も → 4 決める人の番 → 5 これからに入った →
 *   6 試している → 7 入った（最近入ったこと・できること）.
 * Every change bumps `seq` and wakes `waitForChange` (the demo's change notifications).
 */

export const FOLDER = 'AI戦略推進/projects/ACB開発/決定'
export interface Person { id: string; name: string; team: string; roles: string[] }
export const PEOPLE_LIST: Person[] = [
  { id: 'u-sato', name: '佐藤', team: '法人営業', roles: ['user'] },
  { id: 'u-takahashi', name: '高橋', team: 'ACB開発', roles: ['user', 'developer', 'decider'] },
  { id: 'u-kobayashi', name: '小林', team: 'ACB開発', roles: ['user', 'developer'] },
  { id: 'u-nakamura', name: '中村', team: '法人営業', roles: ['user'] },
  { id: 'u-yamamoto', name: '山本', team: 'カスタマーサクセス', roles: ['user'] },
  { id: 'u-ito', name: '伊藤', team: '経理', roles: ['user'] },
]
export const PEOPLE: Record<string, string> = Object.fromEntries([...PEOPLE_LIST.map(p => [p.id, p.name]), ['u-ai', 'AI']])
/** 決める人 (the plugin's role `decider`): the developer who says やる／やらない／保留. Fictional name. */
export const DECIDER = 'u-takahashi'

export type Status = 'thinking' | 'building' | 'trying' | 'soon' | 'done'
export type Bucket = 'dec' | 'jan' | 'febmar' | 'later'
export interface Ability { id: string; area: string; text: string; where: string; since: string; isNew?: true; fromWish?: string }
export interface PlanItem {
  id: string; area: string; title: string; what: string; status: Status; bucket: Bucket; when: string
  slipped?: { was: string; why: string }
  /** Plugin development progress, in words (見本ができた → 作っている → …). */
  steps?: Array<{ label: string; done?: true; now?: true; at?: string }>
  fromWish?: { id: string; people: number }
  why?: string
  updated: string
}
export type WishState = 'tidying' | 'open' | 'deciding' | 'do' | 'dont' | 'hold' | 'already'
export interface Wish {
  id: string; by: string; at: string; words: string; title: string; area: string; state: WishState
  /** The AI's tidy: what is possible already, what it merged. */
  partly?: { text: string; abilityId: string }
  merged?: string
  metoo: Array<{ who: string; situation: string }>
  answer?: { decision: 'do' | 'dont' | 'hold'; when?: string; reason: string; by: string; at: string }
  planId?: string
  approvalId?: string
}
export interface News { id: string; week: string; checked: string; items: Array<{ text: string; area: string; version: string; wish?: string }> }
export interface ApprovalState { id: string; wishId: string; decision: 'do' | 'dont' | 'hold'; when: string | null; reason: string; state: 'pending' | 'approved' | 'sent_back'; note: string | null; decidedAt: string | null; createdAt: string }

const D = (n: string) => `${FOLDER}/${n}.md`

function initialAbilities(): Ability[] {
  return [
    { id: 'ab-minutes-hubspot', area: '法人営業', text: '会議が終わると、議事録から HubSpot と係数表に書く', where: '会議のあと、AI が書く前に「承認のお願い」が届きます', since: '11月から' },
    { id: 'ab-deal-minutes', area: '法人営業', text: '案件の画面から、前回の議事録を開く', where: '案件 → 「つながっている記録」', since: '11月から' },
    { id: 'ab-proposal', area: '法人営業', text: '提案書の下書きを、会社のやり方で作る', where: '案件 → 「提案書を用意する」', since: '11月から' },
    { id: 'ab-thinking', area: 'AIへの相談', text: 'AI の返事の上で「考えたこと」を読める', where: '返事の上の「考えたこと」を開く', since: '12/17 から（0.8.7）' },
    { id: 'ab-relay', area: 'AIへの相談', text: '相談の途中で、別の相談に「〇〇に伝えて」と頼める', where: '相談の入力欄に書くだけ', since: '12/15 から（0.8.5）' },
    { id: 'ab-excel', area: 'AIへの相談', text: 'Excel や PDF を渡して、中身を読んでもらう', where: '相談の入力欄にファイルを置く', since: '10月から' },
    { id: 'ab-draft-reply', area: 'メールと返事', text: '届いたメールや Slack に、返事の下書きができている', where: '受け箱', since: '11月から' },
    { id: 'ab-calendar', area: 'メールと返事', text: '返事で会う日が決まったら、自分のカレンダーに入る', where: '受け箱から返したとき', since: '12/10 から（0.8.3）' },
    { id: 'ab-replied', area: 'メールと返事', text: 'Gmail や Slack で自分で返したら、「返事のお願い」が閉じる', where: '受け箱', since: '12/10 から（0.8.3）' },
    { id: 'ab-tasks', area: 'やること', text: 'AI に頼んだことが、やること一覧に並ぶ', where: '左の「やること」', since: '10月から' },
    { id: 'ab-routine', area: 'やること', text: '毎週の仕事を決めておくと、AI が始めてくれる', where: 'やること → 「定期の仕事」', since: '11月から' },
    { id: 'ab-approval', area: '承認', text: '外に書く前に、決める人に「承認のお願い」が届く', where: 'チャットと やること', since: '10月から' },
    { id: 'ab-sync', area: 'ファイルとフォルダ', text: '会社のフォルダを、みんなの PC とそろえる', where: '左の「ファイル」・右上の同期ボタン', since: '9月から' },
    { id: 'ab-insights', area: 'AIへの相談', text: '気になる動きを「気づき」で知らせてもらう（自分で選んでオン）', where: '設定 → 気づき', since: '12/8 から（0.8.2）' },
  ]
}

function initialPlans(): PlanItem[] {
  return [
    {
      id: 'pl-mail-visibility', area: 'メールと返事', title: 'メールの見え方を、会社ごとに選べる', what: '中身は本人たち、チームには「送った」事実だけ。下書きは書いた人だけ', status: 'trying', bucket: 'dec', when: '12月中', updated: '12/16 小林',
      why: D('メールと連絡'),
    },
    {
      id: 'pl-sales-screen', area: '法人営業', title: '法人営業プラグインの画面', what: '案件の一覧と「次にやること」を、ひとつの画面で見る', status: 'building', bucket: 'jan', when: '1月ごろ', updated: '12/17 高橋',
      slipped: { was: '12月', why: '先に、プラグインに画面を載せる土台をそろえることにしたため' },
      steps: [{ label: '見本ができた', done: true, at: '12/10' }, { label: '作っている', now: true }, { label: '試してもらう' }, { label: '入る' }],
      why: D('プラグインとFDE'),
    },
    {
      id: 'pl-fde-kit', area: 'プラグイン', title: 'FDE がプラグインを作れる道具箱', what: '会社ごとの画面や手順を、開発チームを待たずに作れる', status: 'building', bucket: 'febmar', when: '2〜3月ごろ', updated: '12/15 小林',
      steps: [{ label: '何を入れるか決めた', done: true, at: '12/13' }, { label: '作っている', now: true }, { label: 'FDE に試してもらう' }, { label: '入る' }],
      why: D('プラグインとFDE'),
    },
    {
      id: 'pl-windows', area: 'ACBのアプリ', title: 'Windows でも使える', what: 'Windows の PC にも ACB を入れられる', status: 'thinking', bucket: 'later', when: '4月以降', updated: '12/12 高橋',
      why: D('アプリと配布'),
    },
  ]
}

function initialWishes(): Wish[] {
  return [
    {
      id: 'wish-excel01', by: 'u-ito', at: '12/9', words: 'Excel の表を AI に読んでほしい', title: 'Excel の表を AI に読んでもらう', area: 'AIへの相談', state: 'already',
      partly: { text: 'もうできます。相談の入力欄に Excel を置いてください', abilityId: 'ab-excel' }, metoo: [],
    },
    {
      id: 'wish-english', by: 'u-yamamoto', at: '12/2', words: '英語の会議も議事録にしてほしい', title: '英語の会議も議事録にする', area: '会議と記録', state: 'dont',
      metoo: [{ who: 'u-nakamura', situation: '海外のお客さんと月1回' }],
      answer: { decision: 'dont', reason: '今は日本語の会議にしぼっています。英語の会議が増えたら、もう一度考えます', by: 'u-takahashi', at: '12/5' },
    },
    {
      id: 'wish-phone01', by: 'u-nakamura', at: '11/28', words: 'スマホでやることを見たい', title: 'スマホで、やること一覧を見る', area: 'やること', state: 'hold',
      metoo: [{ who: 'u-sato', situation: '外出が多い日' }, { who: 'u-ito', situation: '' }],
      answer: { decision: 'hold', reason: 'Windows で使えるようになった後に考えます', by: 'u-takahashi', at: '12/1' },
    },
  ]
}

function initialNews(): News[] {
  return [
    {
      id: 'news-1214', week: '12/14〜12/18 の週', checked: '高橋さんが確かめました', items: [
        { text: 'AI の返事の上で「考えたこと」が読めるようになりました', area: 'AIへの相談', version: '0.8.7' },
        { text: '相談の途中で、別の相談に「〇〇に伝えて」と頼めるようになりました', area: 'AIへの相談', version: '0.8.5' },
      ],
    },
    {
      id: 'news-1207', week: '12/7〜12/11 の週', checked: '高橋さんが確かめました', items: [
        { text: '返事で会う日が決まると、自分のカレンダーに入るようになりました', area: 'メールと返事', version: '0.8.3' },
        { text: 'Gmail や Slack で自分で返すと、「返事のお願い」が閉じるようになりました', area: 'メールと返事', version: '0.8.3' },
        { text: '「気づき」を自分で選んでオンにできるようになりました', area: 'AIへの相談', version: '0.8.2' },
      ],
    },
  ]
}

export const SATO_WORDS = '商談の前に、前回の話を1枚にまとめてほしい。毎回、議事録と HubSpot を行ったり来たりしています。'

export function createWorld() {
  const abilities = initialAbilities()
  const plans = initialPlans()
  const wishes = initialWishes()
  const news = initialNews()
  const approvals: ApprovalState[] = []
  let viewer = 'u-sato'
  let today = '12/17（木）'
  let step = 0
  let seq = 1
  let banner: { kind: 'ai' | 'ok' | 'info'; text: string } | null = null
  /** Which view the frame should show after a story step (the demo's convenience; a real screen stays put). */
  let focus: { view: 'abilities' | 'plans' | 'wishes' | 'news'; id?: string } = { view: 'abilities' }
  const waiters: Array<() => void> = []
  const changed = () => { seq += 1; waiters.splice(0).forEach(w => w()) }
  const wish = (id: string) => wishes.find(w => w.id === id)
  const plan = (id: string) => plans.find(p => p.id === id)

  /** PROPOSED records.create: anyone who uses ACB may post a wish in plain words. */
  function postWish(by: string, words: string): Wish {
    const w: Wish = { id: 'wish-prep01', by, at: '12/17', words, title: words.split('。')[0], area: '', state: 'tidying', metoo: [] }
    wishes.unshift(w)
    banner = { kind: 'ai', text: 'リクエストを受け取りました。AI が、もうできることや似たリクエストがないか見ています。' }
    focus = { view: 'wishes', id: w.id }
    changed()
    return w
  }
  function tidy() {
    const w = wish('wish-prep01')!
    w.title = '商談の前に、前回までの話を1枚にまとめる'
    w.area = '法人営業'
    w.state = 'open'
    w.partly = { text: '前回の議事録は、案件の画面からもう開けます。「1枚にまとめる」ところは、まだありません', abilityId: 'ab-deal-minutes' }
    w.merged = '中村さんの「打ち合わせ前の準備メモがほしい」（12/3）を、このリクエストにまとめました'
    w.metoo.push(
      { who: 'u-nakamura', situation: '商談が週に5件ほど。準備に毎回15分かかる' },
      { who: 'u-yamamoto', situation: '引き継いだお客さんとの最初の打ち合わせの前に欲しい' },
    )
    banner = { kind: 'ai', text: 'AI がリクエストを整理しました。一部はもうできます。中村さん・山本さんが「私も」と書いています。' }
    focus = { view: 'wishes', id: w.id }
  }
  function toDecider() {
    viewer = DECIDER
    const w = wish('wish-prep01')!
    w.state = 'deciding'
    banner = { kind: 'info', text: '高橋さんの画面です。決めていないリクエストが 1件あります。' }
    focus = { view: 'wishes', id: w.id }
  }
  /** The screen asked (approvals.request): the answer waits for 承認 on the core's card. */
  function requestAnswer(wishId: string, decision: 'do' | 'dont' | 'hold', when: string | null, reason: string): ApprovalState | null {
    const w = wish(wishId)
    if (!w || viewer !== DECIDER) return null
    const a: ApprovalState = { id: `approval-${wishId.replace('-', '')}`, wishId, decision, when, reason, state: 'pending', note: null, decidedAt: null, createdAt: '2026-12-17T07:10:00.000Z' }
    const i = approvals.findIndex(x => x.id === a.id)
    if (i >= 0) approvals.splice(i, 1)
    approvals.push(a)
    w.approvalId = a.id
    changed()
    return a
  }
  function decide(id: string, approve: boolean, note: string | null): ApprovalState | null {
    const a = approvals.find(x => x.id === id)
    if (!a || a.state !== 'pending') return a ?? null
    a.state = approve ? 'approved' : 'sent_back'
    a.note = note
    a.decidedAt = '2026-12-17T07:12:00.000Z'
    const w = wish(a.wishId)!
    if (approve) {
      w.state = a.decision
      w.answer = { decision: a.decision, when: a.when ?? undefined, reason: a.reason, by: DECIDER, at: '12/17' }
      if (a.decision === 'do') {
        const p: PlanItem = {
          id: 'pl-prep', area: '法人営業', title: w.title, what: '商談の前に、議事録・HubSpot・メールから前回までの話を1枚にする', status: 'thinking', bucket: 'jan', when: a.when ?? '1月ごろ', updated: '12/17 高橋',
          steps: [{ label: '何を1枚に入れるか決める', now: true }, { label: '作る' }, { label: '佐藤さんたちに試してもらう' }, { label: '入る' }],
          fromWish: { id: w.id, people: 1 + w.metoo.length }, why: D('プラグインとFDE'),
        }
        plans.splice(2, 0, p)
        w.planId = p.id
      }
      banner = { kind: 'ok', text: '「やる・1月ごろ」と決めました。佐藤さん・中村さん・山本さんに、理由といっしょに届きます。' }
      if (step < 5) step = 5
      focus = { view: 'plans', id: 'pl-prep' }
    } else {
      delete w.approvalId
      banner = { kind: 'info', text: '答えを考え直します。' }
    }
    changed()
    return a
  }
  function building() {
    viewer = 'u-sato'
    const p = plan('pl-prep')!
    p.status = 'building'
    p.steps = [{ label: '何を1枚に入れるか決めた', done: true, at: '12/19' }, { label: '作っている', now: true }, { label: '佐藤さんたちに試してもらう' }, { label: '入る' }]
    p.updated = '12/22 小林'
    banner = { kind: 'info', text: '佐藤さんの画面です。あなたのリクエストが「作っている」になりました。' }
    focus = { view: 'plans', id: p.id }
  }
  function trying() {
    today = '1/13（水）'
    const p = plan('pl-prep')!
    p.status = 'trying'
    p.steps = [{ label: '何を1枚に入れるか決めた', done: true, at: '12/19' }, { label: '作った', done: true, at: '1/9' }, { label: '佐藤さん・中村さんが試している', now: true }, { label: '入る' }]
    p.updated = '1/13 小林'
    const ms = plan('pl-mail-visibility')!
    ms.status = 'done'
    const sales = plan('pl-sales-screen')!
    sales.steps = [{ label: '見本ができた', done: true, at: '12/10' }, { label: '作った', done: true, at: '1/8' }, { label: '試してもらっている', now: true }, { label: '入る' }]
    sales.status = 'trying'
    sales.updated = '1/13 高橋'
    banner = { kind: 'info', text: '1/13：あなたのリクエストを、佐藤さん・中村さんが試しています。' }
    focus = { view: 'plans', id: p.id }
  }
  function released() {
    today = '1/22（金）'
    const p = plan('pl-prep')!
    p.status = 'done'
    p.updated = '1/21 小林'
    plan('pl-sales-screen')!.status = 'done'
    const w = wish('wish-prep01')!
    abilities.unshift({ id: 'ab-prep', area: '法人営業', text: '商談の前に、前回までの話を1枚にまとめる', where: '案件 → 「商談の前」', since: '1/21 から（0.9.2）', isNew: true, fromWish: w.id })
    abilities.unshift({ id: 'ab-sales-screen', area: '法人営業', text: '案件の一覧と「次にやること」を、ひとつの画面で見る', where: '左の「法人営業」', since: '1/21 から（0.9.2）', isNew: true })
    abilities.push({ id: 'ab-mail-vis', area: 'メールと返事', text: 'メールの見え方を、会社ごとに選べる', where: '設定 → メール（管理役）', since: '12/24 から（0.8.9）' })
    news.unshift({
      id: 'news-0118', week: '1/18〜1/22 の週', checked: '高橋さんが確かめました', items: [
        { text: '商談の前に、前回までの話を1枚にまとめられるようになりました', area: '法人営業', version: '0.9.2', wish: w.id },
        { text: '法人営業プラグインに画面ができました。案件の一覧と「次にやること」を、ひとつの画面で見られます', area: '法人営業', version: '0.9.2' },
      ],
    })
    banner = { kind: 'ok', text: '1/22：あなたのリクエストが入りました。「最近入ったこと」と「できること」に載っています。' }
    focus = { view: 'news' }
  }

  return {
    get step() { return step },
    get seq() { return seq },
    get banner() { return banner },
    get focus() { return focus },
    get viewer() { return viewer },
    get today() { return today },
    setViewer(id: string) { if (PEOPLE[id]) { viewer = id; banner = null; changed() } },
    abilities: () => abilities,
    plans: () => plans,
    wishes: () => wishes,
    news: () => news,
    wish,
    plan,
    approval: (id: string) => approvals.find(a => a.id === id),
    postWish,
    requestAnswer,
    decide,
    /** A person's records.act on a wish (today's op): 私も with their situation. */
    act(recordId: string, action: string, note: string | undefined): boolean {
      const w = wish(recordId)
      if (w && action === 'me_too' && !w.metoo.some(m => m.who === viewer) && w.by !== viewer) {
        w.metoo.push({ who: viewer, situation: note ?? '' })
        changed(); return true
      }
      return false
    },
    advance(): boolean {
      if (step >= 7) return false
      step += 1
      if (step === 1) { focus = { view: 'plans' }; banner = null }
      else if (step === 2) { if (!wish('wish-prep01')) { postWish('u-sato', SATO_WORDS); return true } }
      else if (step === 3) tidy()
      else if (step === 4) toDecider()
      else if (step === 5) {
        const w = wish('wish-prep01')!
        if (w.state === 'deciding') {
          requestAnswer(w.id, 'do', '1月ごろ', '法人営業プラグインの画面に「商談の前」として入れます。画面ができる 1月ごろに。')
          decide(`approval-${w.id.replace('-', '')}`, true, null)
          return true
        }
      }
      else if (step === 6) { building(); trying() }
      else if (step === 7) released()
      changed()
      return true
    },
    waitForChange(since: number, timeoutMs = 25_000): Promise<number> {
      if (seq > since) return Promise.resolve(seq)
      return new Promise(resolve => {
        const done = () => { clearTimeout(timer); resolve(seq) }
        const timer = setTimeout(() => { const i = waiters.indexOf(done); if (i >= 0) waiters.splice(i, 1); resolve(seq) }, timeoutMs)
        waiters.push(done)
      })
    },
  }
}
export type World = ReturnType<typeof createWorld>
