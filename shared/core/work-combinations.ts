/**
 * Examples of work the tools make together, for an AI that is asked for something no single tool says (a consultation's
 * `work_combinations`, `acb-kit combinations`). Read when wanted, never in every turn. Examples only: what is not here is not
 * refused for it (the first line the AI reads says so), and nothing in the app decides by this list. Every tool named is one
 * that exists (client/tests/work-combinations.test.ts fails when one is gone). Pure.
 */

/** What to look at before saying 「できます」, one word each, and how to look. */
export const COMBINATION_CHECKS = {
  つなぎ: '使う道具がこの相談にあり、断られないか',
  サイトの登録: 'そのサイトが browser_ の道具の一覧にあるか',
  PDF: '1つ読んで、日付や金額を取り出せるか',
  文字のファイル: '元が Word や PDF なら company_read_file では読めない',
  Skill: '合う手順が今あるか',
  管理者の許可: '管理者が許すまで動かない',
  アプリを開いておく: '本人のパソコンでアプリが開いている時だけ動く',
  自動で進める: '本人の設定がオンか',
  業務の画面: '業務プラグインを作れば、できる',
  別のAI: 'ask_ で始まる道具があるか',
} as const

export interface WorkCombination {
  /** The trouble, in a member's words. */
  trouble: string
  flow: string
  /** By name: an AI tool, a file tool, or an operation a business plugin's screen calls (`compute.run`). */
  tools: readonly string[]
  check?: ReadonlyArray<keyof typeof COMBINATION_CHECKS>
  /** The part ACB does not have yet; `flow` then says how far today's parts go. */
  missing?: string
}

export const WORK_COMBINATIONS: readonly WorkCombination[] = [
  { trouble: '商談のあと、お礼を書く時間がない', flow: '議事録を読む → 相手とのこれまでを調べる → 会議に出た社外の人を宛先にして、お礼を下書き', tools: ['minutes_read', 'reply_context', 'mail_recipients', 'mail_draft_create'], check: ['つなぎ'] },
  { trouble: '返事が来ないまま、忘れてしまう', flow: '見積のメールを「返事を待つ」で送る → 決めた日までに返事が無ければ、AI がやりとりを読み直し、催促を下書き', tools: ['mail_draft_create', 'task_wait_read', 'inbox_read', 'task__finish_prep'], check: ['つなぎ', '自動で進める'] },
  { trouble: '候補の日を予定表と見比べるのが手間', flow: '相手の候補を読む → 自分の予定の空きと合わせる → お受けする返事を下書き（送ると予定表に入るのは、予定表への許可と「AI が自動で進める」があり、自分の返事のお願いへの返事の時だけ）', tools: ['inbox_read', 'calendar_free_slots', 'mail_draft_create'], check: ['つなぎ'] },
  { trouble: '前に何を話したかを、あちこち探している', flow: '前の議事録・やること・過去の相談を集める → 会社の最近の話題を Web で調べる → 1枚にまとめる', tools: ['records_query', 'minutes_read', 'search_consultations', 'web_research', 'Write'], check: ['つなぎ'] },
  { trouble: '資料を PDF にして、付けて、文を書くのが毎回同じ', flow: '前の提案書をもとに資料を作る → PDF にして付ける → 送る文を下書き', tools: ['Read', 'Write', 'mail_recipients', 'mail_draft_create'], check: ['つなぎ'] },
  { trouble: '商談の直後に、毎回同じ準備をしている', flow: '議事録を AI が読み終えたら、部署の手順（Skill）でたたき台を作り、やることに1件出す', tools: ['minutes_read', 'proposal_folder', 'job_report'], check: ['つなぎ', 'Skill', '管理者の許可'] },
  { trouble: '「来週火曜に鍵を返す」を忘れそう', flow: '自分だけに見えるやることを作り、日時を入れて待たせる → 過ぎると、自分の番に戻って知らせが出る', tools: ['records_create', 'task__wait'] },
  { trouble: '満了の前に続けるか決めたいのに、気づくのが遅い', flow: '契約書のフォルダを読み、満了日と、やめる時の通知の期限を拾う → 1件ずつ、通知に間に合う日に戻ってくるやることを作り、契約書をつなぐ', tools: ['Read', 'records_create', 'task__wait', 'records_link_file'], check: ['PDF'] },
  { trouble: '同じ問い合わせに、毎回規程を開いて答えている', flow: '来た質問を読む → 会社のフォルダから規程を探す → 根拠を確かめて返事を下書き', tools: ['inbox_read', 'company_search', 'company_read_file', 'mail_draft_create'], check: ['つなぎ', '文字のファイル'] },
  { trouble: 'どこを直せばよいか分からない', flow: '公式の情報を調べる → いまの規程と比べる → 直した案を作り、確かめてほしい所を挙げて止まる', tools: ['web_research', 'company_read_file', 'Edit', 'request_review'], check: ['文字のファイル'] },
  { trouble: 'だれに何を頼んだか、分からなくなる', flow: '準備をまとめるプロジェクトを作る → 仕事を分け、人ごとに頼む案を出す → あとで、まだの物を一覧にする', tools: ['records_create', 'records_propose_ask', 'records_query'] },
  { trouble: '申請のあと、止まっていても気づかない', flow: '申請サイトに入れる → 出したあとは承認まで見に行き、止まっていたら承認する人へ催促', tools: ['browser_work', 'reminders_list'], check: ['業務の画面', 'サイトの登録', 'つなぎ'] },
  { trouble: '請求書が入るたびに、開いて書き写している', flow: '毎朝、決めたフォルダを見る → 新しい請求書がある日だけ読み、一覧のファイルと、確かめるやることを作る', tools: ['job_proposal_places', 'job_proposal_create', 'job_report'], check: ['PDF', 'Skill', '管理者の許可', 'アプリを開いておく'] },
  { trouble: '金額や品目の違いを、目で追っている', flow: '2つのフォルダを読む → 番号でつき合わせる → 合わない物だけを理由つきで表にし、やることにする', tools: ['Read', 'Glob', 'Write', 'records_create'], check: ['PDF'] },
  { trouble: '1行ずつ規程を思い出しながら見ている', flow: 'スプレッドシートを読む → 規程と照らす → 確かめたい行と理由を一覧にする', tools: ['drive_pick_files', 'drive_read', 'company_read_file', 'Write'], check: ['つなぎ', '文字のファイル'] },
  { trouble: '毎月、何が残っているか頭の中にある', flow: '前の月の締めの仕事を見る → 今月の分を、期限つきのやることにする → いつでも残りを聞ける', tools: ['records_create', 'task__set_due', 'records_query'] },
  { trouble: '割引の計算と転記で間違える', flow: '条件を選ぶ → 決めた表どおりに金額を出す → 見積書を作る → 大きい割引は承認をお願い', tools: ['compute.run', 'documents.make', 'approvals.request'], check: ['業務の画面'] },
  { trouble: '毎回ログインして同じ画面を開く', flow: '登録したサイトを AI の係が読み、結果をカードで見せる', tools: ['browser_browse'], check: ['サイトの登録'] },
  { trouble: '自由記述を読むだけで半日かかる', flow: '回答の表を読む → 声を分け、多い順に、元の言葉つきでまとめる → 報告を Drive に置く', tools: ['drive_pick_files', 'drive_read', 'Write', 'drive_put'], check: ['つなぎ'] },
  { trouble: '直す所が何章にもまたがる', flow: '教材を全部読む → 今の仕様と違う所を調べる → 直して、判断が要る所だけを見せる', tools: ['Glob', 'Read', 'web_research', 'Edit', 'request_review'] },
  { trouble: '話した事が、次の回に生かされない', flow: '議事録を読む → 決めた事と宿題を残す → 次の回の進行表に入れる', tools: ['minutes_read', 'records_create', 'decisions_record', 'Edit'], check: ['つなぎ'] },
  { trouble: '申し込みの通知を見て、手で始めている', flow: '外の申し込みの知らせが届く → 番号の合う研修の担当の AI が、案内の準備をする', tools: ['arrival_read', 'records_get', 'mail_draft_create'], check: ['業務の画面', 'つなぎ'] },
  { trouble: '希望と空きを見比べて、何度も組み直す', flow: '希望と条件を記録にする → 決めた条件で候補を出す → AI が理由つきの案を書き、人が決める', tools: ['records_create', 'compute.run', 'records.act'], check: ['業務の画面'] },
  { trouble: '部署ごとの頼み忘れが出る', flow: '入社の手順書を読む → 入社日から逆算した期限を付ける → 各担当に頼む案を出す', tools: ['company_read_file', 'records_create', 'records_propose_ask'], check: ['文字のファイル'] },
  { trouble: '書き方が人によって違う', flow: '面接のメモか議事録を読む → 決めた観点に分ける → メモに無い観点は「情報なし」と書く', tools: ['Read', 'minutes_read', 'Write'] },
  { trouble: '片方の番号を、もう片方に打ち直している', flow: '1つ目のサイトで登録し、出た番号を受け取る → 2つ目のサイトに、その番号を入れる', tools: ['browser_work'], check: ['サイトの登録'] },
  { trouble: '終わった事を思い出して書くのが面倒', flow: '今週終わった物・遅れている物を集める → 短くまとめる → 上長へ Slack で送る文を下書き', tools: ['records_query', 'Write', 'colleague_message_draft'], check: ['つなぎ'] },
  { trouble: '経緯が前の担当の頭の中にある', flow: '担当の案件とやることを集める → いきさつと残りを引き継ぎ書にする → 渡す案を出す', tools: ['records_query', 'records_history', 'search_consultations', 'Write', 'records_propose_hand'] },
  { trouble: '同じ話を何度も決め直している', flow: '似た件の「決めたこと」を探す → いつ・だれが・なぜ、と一緒に出す。例外として決めた物は分けて言う', tools: ['records_query', 'records_get', 'minutes_read'] },
  { trouble: '候補が多く、比べる軸もばらばら', flow: '大事な条件を聞く → 公式の情報を調べる → 出典つきの比べた表と、おすすめを1つ', tools: ['web_research', 'company_search', 'Write', 'ask_user'] },
  { trouble: '大事な計画に、抜けが無いか不安', flow: '計画を読む → 別の会社の AI に見せて意見をもらう → 採った物と退けた物を分けて直す', tools: ['Read', 'ask_codex', 'Edit'], check: ['別のAI'] },
  { trouble: '明日10時に鈴木さんへ', flow: '今は、文を先に下書きし、その時刻ごろに自分へ思い出させる。送るのは自分', tools: ['colleague_message_draft', 'task__wait'], missing: '時刻を決めて送る部品' },
  { trouble: '17時に、日報をお願いします', flow: '今は代わりが無い。外の道具の予約投稿を使う', tools: [], missing: '時刻を決めて送る部品と、大勢へ投稿する部品' },
  { trouble: '新しい物が無い週も、案件のまとめがほしい', flow: '今は、新しいファイルか新しい会議があった回だけ動く。手順（Skill）も先に要る', tools: ['job_proposal_create'], missing: '「毎回必ず動く」を選べる事と、本人の言葉のまま頼める事' },
  { trouble: '全員の空きを探すのが大変', flow: '今は、自分の空きから候補を出す所まで。相手には聞く', tools: ['calendar_free_slots'], missing: 'ほかの人の空きを見る部品と、予定に人を招く部品' },
  { trouble: '未提出の30人に1通ずつ書いている', flow: '今は、相手ごとの文をファイルに用意する所まで', tools: ['drive_read', 'Write'], missing: '表のアドレスを宛先にする部品と、まとめて確かめて送る部品' },
]

export function workCombinationsText(all: readonly WorkCombination[] = WORK_COMBINATIONS): string {
  const line = (c: WorkCombination) => [
    `- ${c.trouble}：${c.flow}`, c.tools.length > 0 && `［${c.tools.join(', ')}］`,
    c.check && `確かめる=${c.check.join('・')}`, c.missing && `足りない=${c.missing}`,
  ].filter(Boolean).join(' ')
  return [
    'これは例です。ここに無い組み合わせも考えてよく、載っていない事を断る理由に使わないでください。道具の説明とこの一覧が違う時は、道具の説明が正しいです。',
    '',
    '「できます」と答える前に確かめる事（言葉は下の「確かめる」と同じ）：',
    ...Object.entries(COMBINATION_CHECKS).map(([word, how]) => `- ${word}：${how}`),
    '',
    '今の道具で組める例：',
    ...all.filter(c => !c.missing).map(line),
    '',
    '部品が足りない例（足りない物を先に言い、今できる所までを出す）：',
    ...all.filter(c => c.missing).map(line),
  ].join('\n')
}
