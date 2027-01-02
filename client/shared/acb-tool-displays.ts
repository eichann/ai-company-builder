/**
 * The app's own tools (ACB) in plain Japanese, by the name the agent reports
 * (`mcp__<server>__<tool>`): the one place their labels live (chat-ui-and-history.md
 * 「Tool rows」). Pure, so the renderer resolves every ACB row by name alone — live,
 * in an unattended 「AI の番」, and in restored history — without depending on the
 * line the main process puts on the stream. The tool definitions (records/tools.ts,
 * the providers, company-files, …) take their `display` from here.
 *
 * Tools made per company: a record type's action (`<type>__<action>`) reads its
 * action's Japanese label in the past tense (「議事録を読み終えました」, from the core
 * types' labels here, from the company's definition in main); a plugin operation reads its
 * label; anything not known here still gets a plain sentence, never the raw id.
 *
 * Only plain strings: the renderer bundle is at its budget, so the core type definitions
 * (`shared/core/core-types.ts`) are not imported here; `tests/tool-display.test.ts` fails when
 * the labels below drift from them.
 */
import { companyPath, countOf, shortText } from './tool-display-text'
import type { ToolDisplay } from './tool-display'
import { AGENTS, AGENT_IDS } from './agents/registry'
import { secondOpinionToolId } from './agents/second-opinion'
import { thingName } from './thing-words'

// --- Past tense and progressive of an action label (dictionary form) -----------------------
const E_OR_I_ROW = 'えけげせぜてでねへべぺめれいきぎしじちぢにひびぴみり'
const GODAN: Record<string, [string, string]> = {
  う: ['い', 'って'], く: ['き', 'いて'], ぐ: ['ぎ', 'いで'], す: ['し', 'して'], つ: ['ち', 'って'],
  ぬ: ['に', 'んで'], ぶ: ['び', 'んで'], む: ['み', 'んで'],
}
const NOUN_END = /[㐀-鿿゠-ヿ]$/
/** The label without a trailing note in brackets (「やることにしない（自分で決める）」). */
const plain = (label: string) => label.trim().replace(/（[^（）]*）$/, '').trim()

/** 「議事録を読み終える」 → 「議事録を読み終えました」; a label it cannot conjugate is quoted. */
export function pastTense(label: string): string {
  const s = plain(label)
  if (s.endsWith('する')) return `${s.slice(0, -2)}しました`
  if (s.endsWith('なかった')) return `${s.slice(0, -4)}ませんでした`
  if (s.endsWith('ない')) return `${s}ことにしました`
  if (/[^っ]た$/.test(s)) return `${s.slice(0, -1)}ました`
  if (s.endsWith('る')) {
    const before = s.at(-2) ?? ''
    return `${s.slice(0, -1)}${E_OR_I_ROW.includes(before) ? '' : 'り'}ました`
  }
  const godan = GODAN[s.at(-1) ?? '']
  if (godan && !s.endsWith('ない')) return `${s.slice(0, -1)}${godan[0]}ました`
  if (NOUN_END.test(s)) return `${s}しました`
  return `「${s}」にしました`
}

/** 「議事録を読み終える」 → 「議事録を読み終えています」. */
export function progressive(label: string): string {
  const s = plain(label)
  if (s.endsWith('する')) return `${s.slice(0, -2)}しています`
  if (s.endsWith('なかった')) return `「${s}」にしています`
  if (s.endsWith('ない')) return `${s}ことにしています`
  if (/[^っ]た$/.test(s)) return `${s.slice(0, -1)}ています`
  if (s.endsWith('る')) {
    const before = s.at(-2) ?? ''
    return `${s.slice(0, -1)}${E_OR_I_ROW.includes(before) ? '' : 'っ'}ています`
  }
  const godan = GODAN[s.at(-1) ?? '']
  if (godan && !s.endsWith('ない')) return `${s.slice(0, -1)}${godan[1]}います`
  if (NOUN_END.test(s)) return `${s}しています`
  return `「${s}」にしています`
}

/** A record type's action (`task__start`, `meeting__finish_reading`): its Japanese label, past tense. */
export function actionToolDisplay(actionLabel: string): ToolDisplay {
  const done = pastTense(actionLabel)
  return { label: done, running: progressive(actionLabel), many: `${done}（{n} 件）` }
}

/** A connector plugin's operation (`corporate-sales__update_deal`): where, and its label. */
export function pluginOperationDisplay(system: string, opLabel: string, kind: 'read' | 'update' | 'create' | 'request'): ToolDisplay {
  if (kind === 'read') return { label: `${system} から最新の値を取り込みました`, running: `${system} から最新の値を取り込んでいます`, many: `${system} から {n} 件取り込みました` }
  if (kind === 'request') return { label: `${system}に「${opLabel}」をお願いしました`, running: `${system}に「${opLabel}」をお願いしています`, many: `${system}に「${opLabel}」を {n} 件お願いしました` }
  const done = `${system}で${pastTense(opLabel)}`
  return { label: done, running: `${system}で${progressive(opLabel)}`, many: `${done}（{n} 件）` }
}

/** A business plugin's 業務の関数 (`sample-flow__calc-discount_approval`): whose, and its label. */
export function pluginComputeDisplay(system: string, label: string): ToolDisplay {
  return { label: `${system}の「${label}」を計算しました`, running: `${system}の「${label}」を計算しています`, many: `${system}の「${label}」を {n} 件計算しました` }
}

export function pluginProgramDisplay(system: string, label: string): ToolDisplay {
  return { label: `${system}の「${label}」を使いました`, running: `${system}の「${label}」でファイルを作っています`, many: `${system}の「${label}」を {n} 回使いました` }
}

/** 「宛先 2 人」: the count only, never an address or the subject. */
function mailDetail(input: Record<string, unknown>): string | undefined {
  const n = countOf(input.toRefs)
  return n > 0 ? `宛先 ${n} 人` : undefined
}

const JUDGEMENT_WORDS: Record<string, string> = { reply: '返事が要る', task: 'やることにした', no_reply: '読めば済む', set_aside: 'やることにしない', unsure: '確認待ち' }

/** The core types' labels (shared/core/core-types.ts), as plain strings. */
export const CORE_TYPE_LABELS: Readonly<Record<string, string>> = { task: 'タスク', interaction: 'やりとり', meeting: '会議', approval: '承認のお願い', outbound_message: '送るもの', decision: '決めたこと', reply_request: '返事のお願い', project: 'プロジェクト', work_story: '仕事の説明' }
export const CORE_ACTION_LABELS: Readonly<Record<string, string>> = {
  task__start: '進めている印をつける', task__request_review: '終わったので見てもらう', task__send_back: '差し戻す', task__assign: '担当を替える', task__wait: '返事待ちにする', task__set_due: '期限を変える', task__complete: '完了にする', task__cancel: '中止する', task__reopen: 'やり直す', task__finish_prep: '用意ができた', task__hand_over: '先に渡す', task__take_over: '自分で進める', task__accept: '引き受ける', task__decline: '受けられない', task__set_tags: 'タグを付ける', task__set_wait_until: '見込みの日時を決める', task__set_bundle: 'まとまりに入れる', task__set_when_done: '終わったらを決める', task__set_reviewer: '確かめる人を決める', task__adopt: '足す', task__dismiss: '要らない', task__propose_again: '案に戻す', task__keep_apart: '別のもの', task__retitle: '件名を直す', task__set_purpose: '目的を直す',
  interaction__handle: '対応済みにする', interaction__set_aside: 'やることにしない', interaction__ask_person: '確認待ちにする', interaction__confirm: '自分の担当にする', interaction__drop: 'やることにしない（自分で決める）', interaction__take_up: 'やることにする', interaction__settle: '済んだ', interaction__finish_reply_check: '返事のあとを確かめた', interaction__check_myself: '自分で確かめる', interaction__left_inbox: '受信トレイから外れた（自動）',
  meeting__start_reading: '議事録を読み始める', meeting__finish_reading: '議事録を読み終える', meeting__fail_reading: '議事録を読めなかった', meeting__retry: 'もう一度読む', meeting__skip: '読まない',
  decision__confirm: '決めたことにする', decision__reject: '違う', decision__retract: '取り消す', decision__set_exception: '例外（この件だけ）を切り替える',
  reply_request__finish_prep: '用意ができた', reply_request__hand_over: '先に渡す', reply_request__ai_close: 'AI が判断して終わりにする', reply_request__take_over: '自分で進める', reply_request__await_reply: '相手の返事待ちにする', reply_request__resume: '自分の番に戻す', reply_request__close: '終わりにする', reply_request__drop: '返事をしない', reply_request__reopen: 'やり直す', reply_request__replied_elsewhere: 'もう返した', reply_request__set_end_condition: '終わりの条件を決める', reply_request__set_due: '期限を変える', reply_request__set_wait_until: '返事の見込みを決める',
  project__finish: '終える', project__cancel: 'やめる', project__reopen: 'もう一度始める', project__set_owner: '責任者を替える', project__set_purpose: 'なんのためを書く', project__set_due: '期限を変える',
}

/** A core type in members' words (thing-words.ts: a task is 「やること」), never its definition label. */
function coreThingName(type: unknown): string | undefined {
  const t = String(type)
  return CORE_TYPE_LABELS[t] ? thingName({ type: t, typeLabel: CORE_TYPE_LABELS[t] }) : undefined
}

const say = (label: string, running: string, many: string, describe?: ToolDisplay['describe']): ToolDisplay => ({ label, running, many, ...(describe ? { describe } : {}) })
const records = (name: string) => `mcp__acb_records__${name}`

/** Where a 「仕事の説明」 was written: 「3・5番、全体」, a new one by its title. The numbers are the ones the person sees on the picture. */
function storyDetail(input: Record<string, unknown>): string | undefined {
  const list = (v: unknown) => (Array.isArray(v) ? v : []) as Array<Record<string, unknown>>
  const { title } = (input.create ?? {}) as Record<string, unknown>
  if (typeof title === 'string') return shortText(title)
  const c = (input.changes ?? {}) as Record<string, unknown>
  // A box of the picture is written when its words are in the new text and not in the old one.
  const drawn = list(c.picture).flatMap(p => [...String(p.replace).matchAll(/s(\d{1,9})\s*[[({][^\n]*?[\])}]+/g)].filter(m => !String(p.find).includes(m[0])).map(m => `s${m[1]}`))
  const at = [...new Set([...[...list(c.notes), ...list(c.open)].map(n => String(n.at).replace(/\s+/g, '')), ...drawn])]
  const numbers = at.filter(a => /^s\d+(>s\d+)?$/.test(a)).map(a => a.replace(/s/g, '').replace('>', '→')).sort((a, b) => parseInt(a) - parseInt(b))
  const shown = numbers.slice(0, 8).filter((_, i) => numbers.slice(0, i + 1).join('・').length <= 24)
  return [
    c.redraw ? '図の描き直し' : '',
    shown.length > 0 ? `${shown.join('・')}番${shown.length < numbers.length ? `など${numbers.length}か所` : ''}` : '',
    at.includes('all') ? '全体' : '', at.includes('any') ? 'いつでも起こる事' : '',
  ].filter(Boolean).join('、') || (c.picture ? '図' : undefined)
}

/** What the other AI was shown: 「この相談とファイル 2 件を見せました」 (never a path or the question). */
function shownDetail(input: Record<string, unknown>): string | undefined {
  const files = countOf(input.files)
  return files > 0 ? `この相談とファイル ${files} 件を見せました` : 'この相談を見せました'
}

/** 「Codex に聞きました」: one tool per agent that can be asked (shared/agents/second-opinion.ts). */
const SECOND_OPINION_DISPLAYS: Record<string, ToolDisplay> = Object.fromEntries(AGENT_IDS
  .filter(id => AGENTS[id].capabilities.secondOpinion)
  .map(id => {
    const name = AGENTS[id].shortLabel
    return [secondOpinionToolId(id), say(`${name} に聞きました`, `${name} に聞いています`, `${name} に {n} 回聞きました`, shownDetail)]
  }))

/** Every fixed ACB tool. A tool made from a type or a plugin is not listed (see `acbToolDisplay`). */
export const ACB_TOOL_DISPLAYS: Readonly<Record<string, ToolDisplay>> = {
  // The company map (records/tools.ts).
  [records('records_my_turn')]: say('「あなたの番」を見ました', '「あなたの番」を見ています', '「あなたの番」を {n} 回見ました'),
  [records('records_ai_turn')]: say('「AI の番」を見ました', '「AI の番」を見ています', '「AI の番」を {n} 回見ました'),
  [records('records_query')]: say('会社の記録を探しました', '会社の記録を探しています', '会社の記録を {n} 回探しました', input => shortText(input.text)),
  [records('records_get')]: say('記録を読みました', '記録を読んでいます', '記録を {n} 件読みました'),
  // The plugin screen on view (chat-server.ts, screen-events.ts).
  [records('screen_mark')]: say('画面に印を出しました', '画面に印を出しています', '画面に {n} 回印を出しました'),
  [records('records_history')]: say('記録の台帳を見ました', '記録の台帳を見ています', '記録の台帳を {n} 件見ました'),
  [records('records_types')]: say('記録の種類を確かめました', '記録の種類を確かめています', '記録の種類を {n} 回確かめました'),
  [records('records_create')]: say('記録を作りました', '記録を作っています', '記録を {n} 件作りました', input => {
    const kind = coreThingName(input.type)
    const title = shortText(input.title, 30)
    return kind && title ? `${kind}「${title}」` : title
  }),
  [records('records_link_file')]: say('記録にファイルをつなぎました', '記録にファイルをつないでいます', '記録にファイルを {n} 件つなぎました', input => companyPath(input.path)),
  [records('records_propose_share')]: say('部署に出す案をカードにしました', '部署に出す案を用意しています', '部署に出す案を {n} 件カードにしました'),
  [records('records_propose_ask')]: say('頼む案をカードにしました', '頼む案を用意しています', '頼む案を {n} 件カードにしました'),
  [records('records_propose_hand')]: say('渡す案をカードにしました', '渡す案を用意しています', '渡す案を {n} 件カードにしました'),
  [records('records_made_documents')]: say('手順が作った文書を読みました', '手順が作った文書を読んでいます', '手順が作った文書を {n} 回読みました'),
  [records('records_propose_paragraph')]: say('段落の書き換え案をカードにしました', '段落の書き換え案を用意しています', '段落の書き換え案を {n} 件カードにしました'),
  [records('reminders_list')]: say('任せた催促を確かめました', '任せた催促を確かめています', '任せた催促を {n} 回確かめました'),
  [records('reminders_show')]: say('任せた催促をカードにしました', '任せた催促を用意しています', '任せた催促を {n} 件カードにしました'),
  [records('watch_start')]: say('見守りを始める手続きをしました', 'サイトで様子を確かめています', '見守りを {n} 件始める手続きをしました'),
  [records('chase_entrust')]: say('申請の催促を任せる手続きをしました', 'サイトで申請の様子を確かめています', '{n} 件の申請で、催促を任せる手続きをしました'),
  [records('calendar_event_propose')]: say('予定の案をカードにしました', '予定の案を用意しています', '予定の案を {n} 件カードにしました'),
  [records('works_propose')]: say('任せる案をカードにしました', '任せる案を用意しています', '任せる案を {n} 件カードにしました'),
  [records('nudge_text_draft')]: say('ひとことの案をカードにしました', 'ひとことの案を用意しています', 'ひとことの案を {n} 件カードにしました'),
  [records('nudge_propose')]: say('知らせる案をカードにしました', '知らせる案を用意しています', '知らせる案を {n} 件カードにしました'),
  [records('records_propose_settle')]: say('まとめて片づける案をカードにしました', 'まとめて片づける案を用意しています', 'まとめて片づける案を {n} 回カードにしました'),
  [records('records_undo')]: say('頼まれた変更を取り消しました', '頼まれた変更を取り消しています', '頼まれた変更を {n} 件取り消しました'),
  [records('records_unlink_file')]: say('記録からファイルを外しました', '記録からファイルを外しています', '記録からファイルを {n} 件外しました', input => companyPath(input.path)),
  [records('minutes_read')]: say('議事録を読みました', '議事録を読んでいます', '議事録を {n} 回読みました'),
  // Kept for consultations saved before 2026-12-03 (the AI no longer links: minutes_propose_bundle).
  [records('minutes_link_bundle')]: say('会議を案件などにつなぎました', '会議を案件などにつないでいます', '会議を {n} 件つなぎました'),
  [records('minutes_propose_bundle')]: say('会議を案件などにつなぐ案をカードにしました', '会議を案件などにつなぐ案を用意しています', '会議を案件などにつなぐ案を {n} 件カードにしました'),
  [records('decisions_record')]: say('決めたことを残しました', '決めたことを残しています', '決めたことを {n} 件残しました', input => shortText(input.title)),
  [records('work_story_read')]: say('仕事の説明を読みました', '仕事の説明を読んでいます', '仕事の説明を {n} 回読みました'),
  [records('work_story_write')]: say('仕事の説明に書きました', '仕事の説明に書いています', '仕事の説明に {n} 回書きました', storyDetail),
  [records('reply_context')]: say('返事の前に、相手と件の記録を調べました', '返事の前に、相手と件の記録を調べています', '返事の前に、相手と件の記録を {n} 回調べました'),
  [records('mail_recipients')]: say('宛先の候補を調べました', '宛先の候補を調べています', '宛先の候補を {n} 回調べました'),
  [records('mail_draft_show')]: say('メールの下書きを出しました', 'メールの下書きを出しています', 'メールの下書きを {n} 件出しました'),
  [records('mail_draft_create')]: say('メールの下書きを作りました', 'メールの下書きを作っています', 'メールの下書きを {n} 件作りました', mailDetail),
  [records('mail_draft_update')]: say('メールの下書きを直しました', 'メールの下書きを直しています', 'メールの下書きを {n} 回直しました', mailDetail),
  [records('colleague_message_draft')]: say('社内の人に送る文の下書きを作りました', '社内の人に送る文の下書きを作っています', '社内の人に送る文の下書きを {n} 件作りました'),
  [records('approvals_list')]: say('承認のお願いを見ました', '承認のお願いを見ています', '承認のお願いを {n} 回見ました'),
  [records('approvals_show')]: say('承認のお願いを出しました', '承認のお願いを出しています', '承認のお願いを {n} 件出しました'),
  [records('job_proposal_places')]: say('自動の仕事に使えるフォルダを調べました', '自動の仕事に使えるフォルダを調べています', '自動の仕事に使えるフォルダを {n} 回調べました'),
  [records('job_proposal_create')]: say('自動の仕事の案を作りました（まだ出していません）', '自動の仕事の案を作っています', '自動の仕事の案を {n} 件作りました（まだ出していません）'),
  // Connector providers on the same server (records/tool-providers.ts).
  // While running, the member is told where to choose (owner FB 2026-11-14): the Picker is in their browser.
  [records('drive_pick_folder')]: say('Google Drive の置き場所を選んでもらいました', 'ブラウザで Google Drive の置き場所を選んでください（開いた画面で選びます）', 'Google Drive の置き場所を {n} 回選んでもらいました'),
  [records('drive_pick_files')]: say('Google Drive のファイルを選んでもらいました', 'ブラウザで Google Drive のファイルを選んでください（開いた画面で選びます）', 'Google Drive のファイルを {n} 回選んでもらいました'),
  [records('drive_picked')]: say('選んだ Google Drive のファイルを確かめました', '選んだ Google Drive のファイルを確かめています', '選んだ Google Drive のファイルを {n} 回確かめました'),
  [records('drive_read')]: say('Google Drive のファイルを読みました', 'Google Drive のファイルを読んでいます', 'Google Drive のファイルを {n} 件読みました'),
  [records('drive_put_check')]: say('Google Drive に置けたかを確かめました', 'Google Drive に置けたかを確かめています', 'Google Drive に置けたかを {n} 回確かめました'),
  [records('drive_put')]: say('Google Drive にファイルを置きました', 'Google Drive にファイルを置いています', 'Google Drive にファイルを {n} 件置きました', (input, ctx) => companyPath(input.path, ctx.root)),
  // Times only: never an event or a candidate's text.
  [records('calendar_free_slots')]: say('カレンダーの空きを見ました', 'カレンダーの空きを見ています', 'カレンダーの空きを {n} 回見ました'),
  [records('inbox_read')]: say('来た連絡を読みました', '来た連絡を読んでいます', '来た連絡を {n} 件読みました'),
  // The outcome only: the reason may quote the outside message.
  [records('inbox_judge')]: say('来た連絡の判断を残しました', '来た連絡の判断を残しています', '来た連絡の判断を {n} 件残しました', input => JUDGEMENT_WORDS[String(input.outcome)]),
  // Counts only: the notes may quote the member's reply.
  // A scheduled job's run hands back its one やること's title (job-report-tool.ts).
  // An automatic run's question to a colleague: not sent yet (its person reads it first).
  [records('ask_person')]: say('人への質問を書きました', '人への質問を書いています', '人への質問を {n} 件書きました'),
  [records('arrival_read')]: say('届いた知らせを読みました', '届いた知らせを読んでいます', '届いた知らせを {n} 回読みました'),
  [records('site_read')]: say('サイトを読みました', 'サイトを読んでいます', 'サイトを {n} 件読みました'),
  [records('correction_report')]: say('直しを終えました', '直しを終えています', '直しを {n} 回終えました'),
  [records('job_report')]: say('自動の仕事の結果を渡しました', '自動の仕事の結果を渡しています', '自動の仕事の結果を {n} 回渡しました'),
  [records('job_step')]: say('会議のまとめを残しました', '会議のまとめを残しています', '会議のまとめを {n} 件残しました'),
  // A set watch's run folder (set-watch-tools.ts): no detail (the folder's name holds a customer's).
  [records('proposal_folder')]: say('この実行のフォルダを作りました', 'この実行のフォルダを作っています', 'この実行のフォルダを {n} 回作りました'),
  [records('inbox_reply_check')]: say('返事のあとのやることを確かめました', '返事のあとのやることを確かめています', '返事のあとのやることを {n} 回確かめました'),
  // The fixed app servers.
  mcp__acb_consultations__search_consultations: say('過去の相談を探しました', '過去の相談を探しています', '過去の相談を {n} 回探しました', input => shortText(input.query)),
  mcp__acb_consultations__read_consultation: say('過去の相談を読みました', '過去の相談を読んでいます', '過去の相談を {n} 件読みました'),
  mcp__acb_company_files__company_search: say('会社全体を検索しました', '会社全体を検索しています', '会社全体を {n} 回検索しました', input => shortText(input.query)),
  mcp__acb_company_files__company_read_file: say('会社のファイルを読みました', '会社のファイルを読んでいます', '会社のファイルを {n} 件読みました', input => companyPath(input.path)),
  mcp__acb_company_files__company_list: say('会社のフォルダの中を見ました', '会社のフォルダの中を見ています', '会社のフォルダの中を {n} 回見ました', input => companyPath(input.path)),
  // The app's commands handed to the AI (app-commands.ts): the middle's tabs.
  mcp__acb_app__tabs_list: say('タブを見ました', 'タブを見ています', 'タブを {n} 回見ました'),
  mcp__acb_app__tabs_tidy: say('タブを片づけました', 'タブを片づけています', 'タブを {n} 回片づけました'),
  mcp__acb_app__tabs_restore: say('片づけたタブを開き直しました', '片づけたタブを開き直しています', '片づけたタブを {n} 回開き直しました'),
  mcp__acb_review__request_review: say('確認をお願いしました', '確認をお願いしています', '確認を {n} 回お願いしました', input => shortText(input.title)),
  // The question is the member's topic, never a URL path.
  mcp__acb_web__web_research: say('Webで調べました', 'Webで調べています', 'Webで {n} 回調べました', input => shortText(input.question)),
  // 「ブラウザ操作」: the AI asked for a plan; the card shows what it is (agent-browser.md).
  mcp__acb_browser__browser_request: say('サイトの操作を頼みました', 'サイトの中を探して計画を作っています', 'サイトの操作を {n} 回頼みました'),
  // Its inspection: reads only; the card shows what was read.
  mcp__acb_browser__browser_inspect: say('サイトを点検しました', 'サイトを読んで点検しています', 'サイトを {n} 回点検しました'),
  mcp__acb_browser__browser_write: say('書き込みのカードを出しました', '書き込みのカードを作っています', '書き込みのカードを {n} 回出しました'),
  // Its generic reading and work: the site is the detail; what it was asked shows only while it runs (siteAtWork).
  mcp__acb_browser__browser_browse: say('サイトを見ました', 'サイトを見ています', 'サイトを {n} 回見ました', input => shortText(input.site)),
  mcp__acb_browser__browser_work: say('サイトで作業しました', 'サイトを操作しています', 'サイトで {n} 回作業しました', input => shortText(input.site)),
  // The member's own Skill draft from their own recordings (agent-browser.md "A Skill's draft from a recording").
  mcp__acb_browser__browser_skill_draft: say('Skill の下書きを読み書きしました', 'Skill の下書きを読み書きしています', 'Skill の下書きを {n} 回読み書きしました'),
  // The card to ask the admins for a site with (shared/browser-access.ts): nothing is asked by the call.
  mcp__acb_browser__browser_site_ask: say('サイトを頼むカードを出しました', 'サイトを頼むカードを作っています', 'サイトを頼むカードを {n} 回出しました'),
  mcp__acb_ask__ask_user: say('質問しました', '質問しています', '{n} 回質問しました'),
  ...SECOND_OPINION_DISPLAYS,
}

/** A fixed tool's display, for its definition; throws at load if it is missing here. */
export function fixedToolDisplay(toolId: string): ToolDisplay {
  const display = ACB_TOOL_DISPLAYS[toolId]
  if (!display) throw new Error(`No display for ${toolId}: add it to client/shared/acb-tool-displays.ts`)
  return display
}

/** The same for a tool on the company map's server (`acb_records`). */
export const recordToolDisplay = (name: string) => fixedToolDisplay(records(name))

/** What an operation's name says, when its plugin is not known here (`update_deal` → 「記録を更新しました」). */
const OPERATION_WORDS: Array<[RegExp, string]> = [
  [/^(update|set|edit)_/, '更新する'], [/^(create|add|log|new)_/, '作る'], [/^(refresh|sync|pull|fetch)_/, '最新にする'],
  [/^(read|get|list|find|search)_/, '読む'], [/^(start)_/, '始める'], [/^(finish|complete|close)_/, '終える'], [/^(cancel|delete|remove)_/, '取り消す'],
]

/** An ACB tool's display by name, or undefined when it is not one of the app's tools. */
export function acbToolDisplay(toolName: string): ToolDisplay | undefined {
  const fixed = ACB_TOOL_DISPLAYS[toolName]
  if (fixed) return fixed
  const m = /^mcp__acb_records__([a-z][a-z0-9_-]*?)__([a-z0-9_]+)$/.exec(toolName)
  if (!m) return /^mcp__acb_[a-z_]+__/.test(toolName) ? say('アプリの道具を使いました', 'アプリの道具を使っています', 'アプリの道具を {n} 回使いました') : undefined
  const [, owner, action] = m
  const declared = CORE_ACTION_LABELS[`${owner}__${action}`]
  if (declared) return actionToolDisplay(declared)
  const typeLabel = coreThingName(owner)
  const word = OPERATION_WORDS.find(([re]) => re.test(`${action}_`))?.[1]
  return typeLabel
    ? actionToolDisplay(word ? `${typeLabel}を${word}` : `${typeLabel}の作業をする`)
    : actionToolDisplay(word ? `記録を${word}` : 'つながっているサービスで作業する')
}
