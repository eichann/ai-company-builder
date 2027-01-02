// これを外すと起きる事故：だれも見比べないまま同じ役目の概念が並ぶ（任せた仕事が、実行の仕組みとは別の預かりをもう一つ作った）（#1344・#1348）
/**
 * The concept registry: the server's domain concepts, one entry each — its one-line definition, the service area that
 * owns it, its tables, its operation namespaces, and how it differs from the concepts it is easily confused with
 * (the concept audit of 2026-12-21, ACB開発 inbox 「ACB_概念の棚卸し_12-21」). It is a structural fact read only by
 * the structural tests (tests/unit/concepts.test.ts), so it lives next to the areas' table (service-areas.ts) and adds
 * no runtime code.
 *
 * What the test holds (each new thing must be registered here first, so a second concept for the same job is seen
 * in review — the 12/19–21 parallel changes added works' own lease beside the runs' without anyone comparing):
 * ① every table the schema creates is in exactly one concept, every operation namespace (`works` of `works.list`)
 *   in exactly one, and every service area owns at least one concept;
 * ② a table is written (INSERT / UPDATE / DELETE / REPLACE) only from its owner area's code (a writer file's area:
 *   WRITER_AREAS, else the area of the service with the adapter's name);
 * ③ an operation's namespace is owned by the area its tools come from (`source`, SOURCE_AREAS).
 * What broke ② or ③ on 2026-12-21 is listed in concepts-found.json ("found"): it only shrinks, and CI (`--base`)
 * fails when it grows. Anything new that breaks them ("made") needs an approved line in
 * service-areas-allowances.txt (`write <file> <table>` / `op <name>`), like a raise of the areas' baseline.
 *
 *   pnpm tsx tests/helpers/concepts.ts                # print the found list and what breaks now
 *   pnpm tsx tests/helpers/concepts.ts --base <ref>   # CI: the found list has not grown against <ref>'s
 */
import { execFileSync } from 'child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { basename, dirname, join, relative, resolve } from 'path'
import { fileURLToPath } from 'url'
import { SRC, areaOf, type Area } from './service-areas'

export interface Concept {
  /** The registry's key. */
  id: string
  /** The business word (what members and the owner say). */
  label: string
  /** What it is, in one line. */
  definition: string
  /** The owning area; null only for a planned concept (no tables, no operations yet). */
  area: Area | null
  tables: readonly string[]
  /** Operation namespaces (the part before '.' in services/operations/registry.ts). */
  ops?: readonly string[]
  /** Concept id → how this one differs from it (only where they are easily confused). */
  differsFrom?: Readonly<Record<string, string>>
}

export const CONCEPTS: readonly Concept[] = [
  // ── 共通の土台 ──
  {
    id: 'access', label: 'だれが読めるか（共通の判断）', area: 'foundation', tables: [],
    definition: 'メンバー・読める行・結果の形など、どの区画も使う共通の判断。表は持たない。',
  },
  // ── 記録 ──
  {
    id: 'records', label: '記録', area: 'records', ops: ['records', 'changes', 'outside'],
    definition: '会社の型に沿った1件（案件・やること・承認のお願い…）。書くのは record-engine。',
    tables: ['records', 'record_state', 'record_links', 'record_ledger', 'record_ledger_seq', 'record_settings', 'record_types',
      'record_viewers', 'record_viewer_sets', 'record_audiences', 'record_audience_subjects', 'record_index_heads',
      'record_index_problems', 'record_turn_opens', 'record_ai_tokens', 'ai_handed', 'record_contents', 'record_unique_keys'],
  },
  {
    id: 'tasks', label: 'やること', area: 'records', tables: [],
    definition: '頼む人・確かめる人・準備・確認・差し戻し・完了を持つ記録の型（表は records）。',
    differsFrom: { works: '人の責任と確かめ。任せた仕事は AI への頼みごと（確かめが要るものだけ、やることとつなぐ案：棚卸し 2-8）。' },
  },
  {
    id: 'record-migrations', label: '型の移し替え', area: 'records',
    definition: '会社の型を新しい形へ移す実行と、その行き先・作ったもの。',
    tables: ['record_migration_runs', 'record_migration_destinations', 'record_migration_made'],
  },
  {
    id: 'record-switches', label: '使う機能', area: 'records',
    definition: '記録の種類ごとの「使う・使わない」（会社・人）と、必須にした仕事。',
    tables: ['company_record_switches', 'member_record_switches', 'required_work'],
    differsFrom: { works: '「必須にした仕事」は自動の仕事・手順を止めさせない印。任せた仕事とは別。' },
  },
  {
    id: 'skill-uses', label: '相談で使った Skill', area: 'records',
    definition: '相談の中で使った Skill の記録。', tables: ['consultation_skill_uses'],
  },
  // ── 承認 ──
  {
    id: 'approvals', label: '承認のお願い', area: 'approvals', ops: ['approvals'], tables: [],
    definition: '人が［承認］を押すまで外へ何も出さないお願い（記録の型 approval、表は records）。',
    differsFrom: {
      jobs: '自動の仕事の版の「承認」と担当者の同意は設定の OK。メンバーが「承認」と読むのはこちらだけ。',
      'plugin-operations': 'プラグインの操作の approved_by は、承認された後に実行した記録。',
    },
  },
  {
    id: 'work-stories', label: '仕事の説明', area: 'records', tables: ['work_story_drafts', 'work_story_versions', 'work_story_version_texts'],
    definition: '人が話した仕事の進め方（流れの図1枚と、番号に付く説明）。書きかけは書いた人だけの物で、渡した版は後から変わらない。',
    differsFrom: {
      'approved-content': '渡した版は、だれかが承認した中身ではない。何も実行せず、送りもしない。',
    },
  },
  {
    id: 'approved-content', label: '承認した中身', area: 'approvals', tables: ['fixed_payloads'],
    definition: '承認した版の本文と指紋。送る直前にもう一度確かめる（#1296）。',
    differsFrom: { compute: '承認した版から変わっていないことを守る。業務の関数の確かめは「計算の答えが同じ」こと。' },
  },
  {
    id: 'ok-waivers', label: 'OK を省く', area: 'records', tables: ['ok_waivers', 'ok_waiver_uses', 'ok_waiver_declines'],
    definition: '型の決まりの OK を出す人が、決めた範囲の中だけ OK なしで決まるようにしたこと（足すだけ・終わるだけ）と、それで決まった書き込み。',
    differsFrom: {
      approvals: '承認のお願いは1件ずつ人が押す。OK を省くのは、押す人が前もって範囲を決め、その中の書き込みに承認のお願いを作らない。',
      works: '「任せた仕事」は AI への頼みごと。OK を省くのは人の承認の手間を減らす決め。',
    },
  },
  // ── メール ──
  {
    id: 'inbox', label: '来た連絡', area: 'mail', definition: 'つないだ受信箱から読んだメールと、その読み方の設定。',
    tables: ['inbox_connections', 'inbox_messages', 'inbox_message_reached', 'inbox_archived', 'inbox_gaps', 'inbox_schedules', 'inbox_settings'],
  },
  {
    id: 'outbound-mail', label: '送るメール', area: 'mail', definition: '下書きから承認を経て送るメールと、その見え方。',
    tables: ['outbound_mails', 'outbound_mail_versions', 'outbound_mail_attachments', 'outbound_sends', 'outbound_typed_recipients', 'mail_visibility_settings'],
  },
  {
    id: 'entrusted-reminders', label: '任せた催促', area: 'mail', tables: ['entrusted_reminders', 'entrusted_reminder_rounds', 'entrusted_reminder_people', 'entrusted_reminder_sends'],
    definition: '本人が一度に見て任せた催促（文・相手・順番・時間）と、回と相手ごとの結果。外で済むまで、時間が来るたびに会社のメンバーへ1通。',
    differsFrom: {
      'outbound-mail': '送るメールは、1通ごとに本人が見て押す。任せた催促は、先に全部の回を見て1回押し、送る直前に外の様子を確かめる。',
      notifications: '知らせは ACB が本人に伝える。任せた催促は、本人の名前で相手に送る。',
      works: '「任せた仕事」は AI への頼みごと。任せた催促は、決まった文をサーバーが送るだけで、AI は動かない。',
    },
  },
  // ── 知らせ ──
  {
    id: 'site-watches', label: '見守り', area: 'notices', tables: ['site_watches', 'site_watch_events'],
    definition: '本人が「起きたら・期限を過ぎたら教えて」と頼んだサイトの件と、成り立った出来事。見るだけで、知らせる相手は本人だけ。',
    differsFrom: {
      'entrusted-reminders': '任せた催促は本人の名前で相手に送る。見守りは誰にも何も送らず、本人にだけ知らせる。',
      notifications: '知らせは ACB が本人に出す1件1件。見守りは、何を見ていて何が起きたかを持つ。',
    },
  },
  { id: 'notifications', label: '知らせ', area: 'notices', definition: 'メンバーへの知らせと、その受け取り方。', tables: ['notifications', 'notification_settings'] },
  // ── 自動の仕事と AI の実行 ──
  {
    id: 'ai-runs', label: '実行（AIの番の実行）', area: 'jobs',
    definition: 'AI が1回実行する単位。対象は記録の手順・自動の仕事の回・外の仕事・任せた仕事。預かり（世代）・二重防止・失敗の行き先。',
    tables: ['ai_runs', 'ai_run_operations', 'ai_run_events', 'run_waits'],
    differsFrom: {
      works: '任せた仕事は頼みごと。その実行は ai_runs の対象 work（棚卸し 2-1）。lease_id は前の版が預かった仕事が終わるまでだけ残る。',
      'run-events': 'ai_run_events はサーバー内部の実行の記録。finished は「もう一度待ち」に移る時にも書く。画面向けのできごととは別。',
      'plugin-operations': 'ai_run_operations は二重に外へ書かないための控え。外への書き込みの実績は plugin_operations。',
    },
  },
  {
    id: 'run-questions', label: '人に聞いて続ける（AI の質問）', area: 'jobs', tables: ['run_questions'],
    definition: '手順の途中の AI が書いた質問を、仕事の担当者が見て押し、会社の1人に聞くこと。答えが来たら、待っていた実行が1回だけ続く。',
    differsFrom: {
      'ai-runs': '待っていること（run_waits）は実行のもので、何を待つかを知らない。質問のほうが待ちを名指しする。',
      approvals: '質問の答えは事実だけ。承認にも、期限や担当の変更にもならない。',
    },
  },
  {
    id: 'jobs', label: '自動の仕事と回', area: 'jobs',
    definition: '決まった時刻（や出来事）で動く仕事の定義（版つき）と、その1回ぶん（回）。回の実行は ai_runs。',
    tables: ['ai_jobs', 'ai_job_versions', 'ai_job_occurrences', 'ai_job_run_steps', 'ai_job_event_cursors', 'ai_job_event_gaps',
      'ai_job_meeting_reviews', 'ai_job_set_reports', 'ai_job_set_feedback', 'ai_job_candidates', 'ai_job_proposals', 'ai_job_settings', 'ai_job_plugin_steps'],
    differsFrom: { works: '自動の仕事は決まった時に繰り返す。任せた仕事は1回きりの頼みごと。' },
  },
  {
    id: 'cloud-deliveries', label: 'クラウドへの受け渡し', area: 'jobs',
    definition: '本人のクラウド実行係に、回（または任せた仕事）を1回渡すこと。期限・分数・混雑待ち・会社の上限。どの実行係が誰のものかと、離れた人の実行係の記録を消す印も持つ。',
    tables: ['ai_cloud_deliveries', 'ai_cloud_quota_waits', 'ai_cloud_limits', 'ai_cloud_member_runners', 'ai_cloud_member_disconnects', 'ai_cloud_runner_removals'],
    differsFrom: { 'ai-runs': '受け渡しは「渡した」こと（attempt は渡した何回目か）。実行そのものと預かりの世代は ai_runs。occurrence_id には任せた仕事の id も入る（棚卸し 2-1）。' },
  },
  {
    id: 'agent-settings', label: 'AI の動きの設定と記録', area: 'jobs',
    definition: 'AI の囲い・止める・セカンドオピニオンの設定と、アプリから届く AI の操作の記録（監査）。',
    tables: ['agent_events', 'agent_event_settings', 'agent_event_settings_history', 'agent_sandbox_settings', 'agent_sandbox_overrides',
      'agent_sandbox_history', 'agent_stops', 'agent_stop_clients', 'second_opinion_settings'],
    differsFrom: { 'run-events': 'agent_events は監査のための操作の記録。画面向けのできごととも、実行の記録とも別。' },
  },
  // ── 任せた仕事 ──
  {
    id: 'works', label: '任せた仕事', area: 'works', ops: ['works'], tables: ['ai_works', 'ai_work_turns', 'ai_work_conversations'],
    definition: '相談から切り出した1件の頼みごと（目的・読むもの・終わりの条件・確かめる人）と、［続けて頼む］の回（何回目の依頼に何ができたか）。',
    differsFrom: {
      'ai-runs': '頼みごとそのもの。預かり・世代・期限・失敗の行き先は ai_runs（対象 work）が持ち、works は「実行してよいか」と結果だけを答える（棚卸し 2-1）。回（turn）は依頼の番号で、世代でも失敗の数でもない。runner_attempt_id は実行係が付ける id で、回数ではない（棚卸し 2-7）。',
      'outside-works': '外の仕事は、業務プラグインが外のサービスの1件に紐づけて持つ下書き。名前だけが似ている。',
    },
  },
  // ── 会議と予定 ──
  {
    id: 'meetings', label: '会議', area: 'meetings', definition: '会議の出来事と、読んで分かったこと、自動で読む会議の設定。',
    tables: ['meeting_events', 'meeting_findings', 'meeting_auto_read', 'meeting_auto_series', 'meeting_series_off'],
  },
  // ── 外のサービスとのつなぎ ──
  {
    id: 'connectors', label: 'つないだサービス', area: 'connectors', definition: '外のサービスへのつなぎ（許可・役目の選択・認証の途中）。',
    tables: ['connector_grants', 'connector_history', 'connector_role_choices', 'connector_setup_seen', 'google_oauth_clients', 'oauth_pending'],
  },
  {
    id: 'google-drive', label: 'Google ドライブ', area: 'connectors', definition: 'ドライブから選んだ・読んだ・置いたもの。',
    tables: ['google_drive_picks', 'google_drive_pick_tickets', 'google_drive_view_picks', 'google_drive_doc_reads', 'google_drive_folder_trust',
      'google_drive_overwrite_confirmations', 'google_drive_puts'],
  },
  {
    id: 'sheet-copies', label: '表への写し', area: 'connectors',
    definition: '業務プラグインが宣言した欄の、記録の今の値を、会社の表の ACB 専用のタブに写すこと。写す先は管理者が認めたものだけ、控えは1回ずつ。',
    tables: ['sheet_destinations', 'sheet_copies', 'sheet_viewer_choices'],
    differsFrom: { 'google-drive': 'ドライブに置くのはファイルそのもの。表への写しは、決まったタブの決まった行のセルだけを書く。' },
  },
  { id: 'slack', label: 'Slack', area: 'connectors', definition: 'Slack のつなぎと届いた出来事。', tables: ['slack_apps', 'slack_accounts', 'slack_events_seen', 'slack_history'] },
  {
    id: 'outside-works', label: '外の仕事', area: 'connectors',
    definition: '業務プラグインが外のサービスの1件に紐づけて持つ仕事（返信の下書きなど）。実行は ai_runs（対象 outside-work）。',
    tables: ['outside_works', 'outside_work_routes', 'outside_work_writes', 'outside_work_context_ids'],
    differsFrom: { works: '任せた仕事（AI への頼みごと）とは別。attempt は「外が変わって1回作り直した」印。' },
  },
  {
    id: 'outside-events', label: '外からの出来事', area: 'connectors', definition: '外のサービスから届く・取りに行く出来事（Webhook・定期の読み取り）。',
    tables: ['webhook_endpoints', 'outside_events', 'outside_poll_cursors', 'outside_poll_runs'],
  },
  {
    id: 'step-arrivals', label: '知らせで始まる手順', area: 'plugins', tables: ['step_arrivals', 'step_arrival_replies'],
    definition: '外から届いた知らせ1件が、業務プラグインの手順1つを始めたか・待っているか・なぜ始めなかったか（知らせの中身は outside_events のまま）。メールの返信は送信×Message-IDでもう始めない控え。実行は ai_runs（対象 step-arrival）。',
    differsFrom: { 'outside-works': '外の仕事は外のサービスの1件に紐づく下書きで、決まった1人の物。こちらは会社の記録1件の、いまの担当の AI の番。', 'outside-events': '届いた知らせそのもの。ここは手順ごとの行き先だけを持つ。' },
  },
  // ── APIキーの預かり ──
  { id: 'broker', label: 'APIキーの預かり', area: 'broker', definition: '会社の API キーを預かり、使わせる仕組み。', tables: ['broker_services', 'broker_keys', 'broker_tokens', 'broker_settings', 'broker_usage', 'broker_history'] },
  // ── プラグイン ──
  {
    id: 'plugins', label: '業務プラグイン', area: 'plugins', definition: '会社に入れた業務プラグインと、その使い手・見え方・つなぎ方。',
    tables: ['plugin_installs', 'plugin_users', 'plugin_audiences', 'plugin_mappings', 'plugin_read_scopes', 'plugin_external_links',
      'plugin_access_log', 'plugin_call_paced', 'plugin_key_refusals', 'plugin_history', 'plugin_policy_acks', 'plugin_money_batches', 'plugin_read_marks'],
    differsFrom: { 'outside-events': '取り込んだ記録が、外のいつまでの変更を写しているか（plugin_read_marks）。一覧を開いた時に読む。外からの出来事の読み取り位置（outside_poll_cursors）は、時計で取りに行く出来事の次のページ。' },
  },
  {
    id: 'plugin-operations', label: 'プラグインの操作', area: 'plugins', tables: ['plugin_operations'],
    definition: '外への書き込み1回（元に戻す情報と承認した人つき）。',
    differsFrom: { 'ai-runs': 'pending の読み方が実行（done）と食い違っている（棚卸し 2-2）。' },
  },
  { id: 'plugin-roles', label: 'プラグインの役目', area: 'plugins', definition: 'プラグインの中の役目と、その割り当て。', tables: ['plugin_role_assignments', 'plugin_role_overrides', 'plugin_role_history'] },
  {
    id: 'plugin-steps', label: 'プラグインの手順', area: 'plugins', definition: '業務プラグインの手順（AI の番）の設定・固定・頼み・相談。画面から始める回（runs）も。', ops: ['runs'],
    tables: ['plugin_step_settings', 'plugin_step_pins', 'plugin_step_requests', 'plugin_step_skills', 'plugin_step_consultations'],
  },
  { id: 'skill-shelf', label: 'Skill の棚', area: 'plugins', definition: '会社で配る Skill の棚と、その版・頼み。', tables: ['shelf_items', 'shelf_versions', 'shelf_requests', 'shelf_history'] },
  // ── 権限と非公開フォルダ ──
  {
    id: 'permissions', label: '見られる人・直せる人', area: 'permissions', definition: 'フォルダごとの読み書きの決まり、非公開フォルダ、部署の管理者、Skill を直せる人、グループ。',
    tables: ['scopes', 'scope_rules', 'scope_repos', 'company_path_salts', 'orphaned_scopes', 'private_folder_archives', 'department_managers',
      'skill_editors', 'skill_editing_settings', 'member_groups', 'member_group_members', 'permission_history', 'push_rejections'],
  },
  { id: 'holding', label: '預かり（非公開フォルダへの受け渡し）', area: 'permissions', definition: 'メンバーの PC から非公開フォルダへ渡すものを預かる。', tables: ['holding_tickets', 'holding_items', 'holding_files'] },
  { id: 'security-alerts', label: '気をつける動き', area: 'permissions', definition: 'まとめてのダウンロードなど、気をつける動きの知らせ。', tables: ['security_alerts', 'security_alert_settings', 'member_download_hours'] },
  // ── 会社と人 ──
  {
    id: 'company', label: '会社と人', area: 'company', ops: ['people', 'me'],
    definition: '会社・メンバー・部署・招待・休み・会社の設定。',
    tables: ['companies', 'memberships', 'departments', 'department_members', 'invitations', 'member_absences', 'client_activity', 'ssh_keys',
      'company_features', 'task_settings', 'admin_setup_marks', 'member_work_switches'],
  },
  { id: 'identities', label: '同じ人の名寄せ', area: 'company', definition: '外のサービスの人と会社のメンバーを結ぶ。', tables: ['identities', 'identity_members', 'identity_proposals', 'identity_history'] },
  { id: 'insights', label: '使われ方', area: 'company', definition: '日ごとの使われ方の数え。', tables: ['insight_daily_counts', 'insight_daily_members', 'insight_marks', 'insight_surfaces'] },
  { id: 'tomari', label: 'とまり', area: 'company', definition: '止まっている仕事の日ごとの数えと報告。', tables: ['tomari_daily_counts', 'tomari_daily_reports'] },
  // ── ブラウザ操作 ──
  {
    id: 'browser', label: 'ブラウザ操作', area: 'browser', definition: '登録した PC のブラウザで行う操作の計画・線・枠・実行と、その許可。',
    tables: ['browser_devices', 'browser_device_history', 'browser_device_asked', 'browser_plan_devices', 'browser_plans', 'browser_executions', 'browser_execution_reports',
      'browser_target_locks', 'browser_type_grants', 'browser_line_plans', 'browser_line_executions', 'browser_execution_steps', 'browser_line_grants',
      'browser_line_locks', 'browser_line_reports', 'browser_site_grants', 'browser_site_grant_history', 'browser_shape_notices', 'browser_shape_report_counts', 'browser_frames',
      'browser_frame_runs', 'browser_frame_promises', 'browser_frame_promise_adds', 'browser_frame_made', 'browser_frame_writes',
      'browser_frame_write_confirms', 'browser_frame_refusal_checks', 'browser_frame_presses', 'browser_frame_resend_presses', 'browser_frame_trials', 'browser_frame_trial_results', 'browser_frame_run_drafts', 'browser_draft_trial_results', 'browser_frame_draft_runs', 'browser_frame_run_steps', 'browser_requests', 'browser_request_writes', 'browser_request_cards', 'browser_write_ledger', 'browser_runs', 'browser_run_log', 'browser_run_writes',
      'browser_recordings', 'browser_skill_drafts', 'browser_skill_draft_recordings', 'browser_skill_requests', 'browser_access_requests', 'browser_skill_approvals', 'browser_skill_text_editors', 'browser_skill_text_seen', 'browser_skill_approval_steps', 'browser_send_list_marks', 'agent_browser_settings', 'agent_browser_overrides',
      'agent_browser_history', 'agent_browser_site_parts', 'browser_blocked_hosts', 'browser_read_sends', 'agent_browser_sign_ins'],
    differsFrom: { 'ai-runs': '単発・線・枠の3系列が、許可の期限と「結果が分からない」の確認を別々に持つ（棚卸し 2-6）。' },
  },
  // ── 業務の操作の口 ──
  {
    id: 'operations-door', label: '業務の操作の口', area: 'operations', tables: [],
    definition: '業務の操作の一覧と、その入口（プラグインの橋・スマホ）。操作の中身は持ち主の区画の道具。',
  },
  {
    id: 'door-mail', label: 'メールを読む（口）', area: 'operations', ops: ['mail'], tables: [],
    definition: '記録の相手とのメールを、本人の許可で今読む（受信と送信・見出しとスレッド）。何も残さない。',
    differsFrom: {
      inbox: '来た連絡は受信箱から取り込んで記録にする。こちらは取り込まず、AI が頼まれた時に相手とのやりとりだけを読む。',
      'outbound-mail': '送るメールは下書き・承認・送信。こちらは読むだけ。',
    },
  },
  {
    id: 'compute', label: '業務の関数', area: 'operations', ops: ['compute'], tables: ['compute_confirmations'],
    definition: 'プラグインが宣言した表・関数で、渡した値から答えを出す。確定の時は計算し直し、同じ答えを記録の書き込みと同じまとまりで残す。',
    differsFrom: { 'approved-content': '「計算の答えが同じ」ことを守る。承認した中身が変わっていないことは fixed_payloads。' },
  },
  // ── 予定（まだ表も操作もない） ──
  {
    id: 'run-events', label: '実行のできごと（画面向け）', area: null, tables: [],
    definition: '実行の様子を画面へ伝える契約（尋ねる・確かめる・見せる・成果物・終わり、#1368。AIへの相談の道具の結果と、画面がいま見せている物も運ぶ）。runs.* が入る時に持ち主を決める。',
    differsFrom: { 'ai-runs': '実行の居場所を表す種類（run_started・run_stopped・run_resumed・run_done・run_failed）は、ai_runs の今の状態から作る。ai_run_events の finished からは作らない（棚卸し 2-5）。' },
  },
  {
    id: 'deliverables', label: '成果物', area: null, tables: [],
    definition: '実行が残すできあがり。今は works.result・回の置き場所・手順の置き場所・artifact の型に散らばる（棚卸し 2-4）。',
  },
  { id: 'imports', label: '取り込み', area: null, tables: [], definition: '予定（まだコードなし）。' },
  { id: 'views', label: 'ビュー', area: null, tables: [], definition: '予定（まだコードなし）。' },
]

/** Where an operation's tools come from (its `source`) → the area that provides them. */
export const SOURCE_AREAS: Readonly<Record<string, Area>> = { records: 'records', works: 'works', compute: 'operations', approvals: 'approvals', people: 'company', mail: 'operations', runs: 'plugins' }

/**
 * Files that write tables whose area is not the area of a service with the same name. Every other writer is an
 * adapter named after its service (adapters/sqlite/works.ts → services/works/works.ts → works).
 */
export const WRITER_AREAS: Readonly<Record<string, Area>> = {
  'adapters/sqlite/meeting-findings.ts': 'meetings',
  'adapters/sqlite/compute-confirmations.ts': 'operations',
  'adapters/sqlite/cloud-deliveries.ts': 'jobs',
  'adapters/sqlite/member-runners.ts': 'jobs',
  'adapters/sqlite/job-run-steps.ts': 'jobs',
  'adapters/sqlite/second-opinion.ts': 'jobs',
  'adapters/sqlite/company-archive.ts': 'company',
  'adapters/sqlite/company-data.ts': 'company',
  'adapters/sqlite/memberships.ts': 'company',
  'cli/company-archive.ts': 'company',
  'adapters/sqlite/connectors.ts': 'connectors',
  'adapters/sqlite/slack.ts': 'connectors',
  'adapters/sqlite/holding.ts': 'permissions',
  'adapters/sqlite/permission-store.ts': 'permissions',
  'adapters/sqlite/scopes.ts': 'permissions',
  'adapters/orphaned-scopes.ts': 'permissions',
  'adapters/private-folders.ts': 'permissions',
  'adapters/sqlite/record-ledger-read.ts': 'records',
  'adapters/sqlite/record-ledger-write.ts': 'records',
  'adapters/sqlite/record-migrations.ts': 'records',
  'adapters/sqlite/record-unique-keys.ts': 'records',
}

/** A table made only while another is rebuilt (renamed into place, or dropped): `<table>_rebuilt` / `<table>_next`. */
const REBUILD = /^(.+)_(rebuilt|next)$/

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../../..')
export const FOUND_FILE = resolve(HERE, '../unit/concepts-found.json')
const FOUND_REL = 'server/tests/unit/concepts-found.json'

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return tsFiles(p)
    return p.endsWith('.ts') && !p.endsWith('.d.ts') ? [p] : []
  })
}

/** Every table the schema creates (db/), with the rebuild temporaries apart. */
export function schemaTables(): { tables: string[]; rebuild: string[] } {
  const all = new Set<string>()
  for (const f of tsFiles(join(SRC, 'db'))) {
    for (const m of readFileSync(f, 'utf8').matchAll(/CREATE TABLE (?:IF NOT EXISTS )?([a-z_][a-z0-9_]*)/g)) all.add(m[1])
  }
  const rebuild = [...all].filter(t => REBUILD.test(t) && all.has(t.match(REBUILD)![1]))
  return { tables: [...all].filter(t => !rebuild.includes(t)).sort(), rebuild: rebuild.sort() }
}

const WRITE = /\b(?:INSERT(?:\s+OR\s+[A-Za-z]+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+[A-Za-z]+)?(?=\s+\S+\s+(?:AS\s+\w+\s+)?SET\b)|DELETE\s+FROM)\s+"?([a-z_][a-z0-9_]*)/gi

export interface Write { file: string; table: string }

export function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}

/** Every static write of a known table outside db/ (a table name built at run time is not seen). */
export function writes(tables: ReadonlySet<string>): Write[] {
  const out: Write[] = []
  for (const f of tsFiles(SRC)) {
    const file = relative(SRC, f)
    if (file.startsWith('db/')) continue
    const seen = new Set<string>()
    for (const m of withoutComments(readFileSync(f, 'utf8')).matchAll(WRITE)) {
      if (tables.has(m[1]) && !seen.has(m[1])) { seen.add(m[1]); out.push({ file, table: m[1] }) }
    }
  }
  return out
}

/** The area of a file that writes tables, or null when nothing says. */
export function writerArea(file: string): Area | null {
  if (WRITER_AREAS[file]) return WRITER_AREAS[file]
  const name = basename(file, '.ts')
  const services = join(SRC, 'services')
  const service = tsFiles(services).find(f => basename(f, '.ts') === name && basename(f) !== 'index.ts')
  return service ? areaOf(relative(services, service).replace(/\.ts$/, '')) : null
}

/** Table → its concept (the registry read once). */
export function tableOwners(): Map<string, Concept[]> {
  const owners = new Map<string, Concept[]>()
  for (const c of CONCEPTS) for (const t of c.tables) owners.set(t, [...(owners.get(t) ?? []), c])
  return owners
}

export interface Found {
  /** `<file> <table>`: a write from outside the table's owner area, found on 2026-12-21. */
  writes: string[]
  /** An operation whose namespace's owner area is not the area its tools come from, found on 2026-12-21. */
  ops: string[]
}

export function readFound(): Found {
  return JSON.parse(readFileSync(FOUND_FILE, 'utf8')) as Found
}

/** What `now` lists that `before` did not (the found list only shrinks). */
export function foundGrowth(before: Partial<Found>, now: Found): string[] {
  const was = new Set([...(before.writes ?? []).map(w => `write ${w}`), ...(before.ops ?? []).map(o => `op ${o}`)])
  return [...now.writes.map(w => `write ${w}`), ...now.ops.map(o => `op ${o}`)].filter(k => !was.has(k))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const found = readFound()
  console.log(`found on 2026-12-21: ${found.writes.length} writes from outside the owner area, ${found.ops.length} operations outside their area`)
  const baseAt = process.argv.indexOf('--base')
  if (baseAt >= 0) {
    let baseText: string | undefined
    try {
      baseText = execFileSync('git', ['show', `${process.argv[baseAt + 1]}:${FOUND_REL}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    } catch { /* the base has no found list yet */ }
    const grown = baseText === undefined ? [] : foundGrowth(JSON.parse(baseText) as Found, found)
    if (grown.length) {
      for (const g of grown) {
        console.error(`::error file=${FOUND_REL}::「見つかったもの」は 2026-12-21 の記録で、増やせません（${g}）。新しく作ったものは、server/tests/unit/service-areas-allowances.txt に「${g}  # 理由: … 期限: YYYY-MM-DD 承認: 未」を足し、オーナーの承認をもらってください。`)
      }
      process.exit(1)
    }
    if (existsSync(FOUND_FILE)) console.log('concepts: the found list did not grow')
  }
}
