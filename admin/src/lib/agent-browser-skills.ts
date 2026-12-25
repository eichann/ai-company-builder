// The words of 「Skill の承認」 (agent-browser.md "A Skill's browser declaration and its approval"). No site word here: a
// Skill's name, domain and addresses are the company's data, shown as they are.
import { browserSkillPlaceWords } from '../../../shared/core/browser-skill'
import type { BrowserSkillStatus } from '../../../shared/types/browser-skills'
import type { BadgeVariant } from '@/components/ui/badge'

export const SKILLS_TITLE = 'Skill の承認'
export const SKILLS_LINK_DESCRIPTION = 'ブラウザを使う Skill の宣言（書き込み先と回数）を確かめて承認する・取り消す'
export const SKILLS_INTRO =
  'ブラウザを使う会社の Skill は、書いてよい送り先と回数を「宣言」に書いています。AI がこの Skill で書き込めるのは、ここで承認した宣言の範囲だけです。宣言をオーナー・管理者が直したときは、直したことが承認になります。ほかの人が直したときは、ここで承認するまで書き込めません。手順の文だけが直ったときは止めずに動き、オーナー・管理者にお知らせが届きます。ただし、オーナー・管理者でもその実行をする本人でもない人の直しが手順の文に入っているときは、ひとりにつき1回だけ、実行の前に確かめのカードが出ます。'
export const SKILLS_EMPTY = 'ブラウザを使う Skill はまだありません。'
export const SKILL_PER_RUN_NOTE = '「承認する」：実行のたびに、計画のカードで［任せる］を押してもらいます。'
export const SKILL_PRE_APPROVED_NOTE = '「前もって承認」：カードなしで動きます（自動の仕事など）。宣言を直したことで承認になったときと、頼まれた手順を承認したときは、最初の1回だけカードが出ます。'
export const SKILL_REVOKE_TITLE = 'この Skill の承認を取り消しますか？'
export const SKILL_REVOKE_DESCRIPTION = '取り消すと、もう一度承認するまで、この Skill では書き込めません。動いている途中の実行は、次の書き込みの前に止まります。'

export const SKILL_STATUS_WORDS: Readonly<Record<BrowserSkillStatus, string>> = Object.freeze({
  waiting: '承認待ち',
  approved: '承認済み',
  pre_approved: '前もって承認',
  text_changed: '手順の文が直った',
  revoked: '取り消し済み',
  invalid: '使えません',
})

/** The badge by meaning (design-system.md): waiting for an approval amber, approved green, the text changed grey information, taken back grey, unusable red. */
export const SKILL_STATUS_BADGE: Readonly<Record<BrowserSkillStatus, BadgeVariant>> = Object.freeze({
  waiting: 'awaiting',
  approved: 'success',
  pre_approved: 'success',
  text_changed: 'info',
  revoked: 'paused',
  invalid: 'failed',
})

/** Which buttons a row offers. */
export function skillActions(status: BrowserSkillStatus): { approve: boolean; preApprove: boolean; revoke: boolean } {
  switch (status) {
    case 'invalid':
      return { approve: false, preApprove: false, revoke: false }
    case 'approved':
      return { approve: false, preApprove: true, revoke: true }
    case 'pre_approved':
      return { approve: true, preApprove: false, revoke: true }
    case 'text_changed':
      return { approve: true, preApprove: true, revoke: true }
    default:
      return { approve: true, preApprove: true, revoke: false }
  }
}

export const howWords = (how: 'approved' | 'edited') => (how === 'edited' ? '宣言を直したので承認' : '承認')

/** Where a Skill belongs: the whole company's, or a department folder's (two departments may each have one name). */
export const skillPlaceWords = browserSkillPlaceWords

/** Said above the list when the server could not look into every place (too many folders or Skills, a folder name it skips). */
export const SKILLS_INCOMPLETE = 'すべての場所を確かめられませんでした（フォルダや Skill が多すぎるか、読めない名前のフォルダがあります）。ここに出ていない Skill があるかもしれません。'

/** A row's name for screen readers: its name and where it belongs. */
export const skillLabel = (s: { name: string; department: string | null }) => `${s.name}（${skillPlaceWords(s.department)}）`

// 「会社で使えるようにしてほしい手順」: members' Skill drafts made from what they showed the AI (services/browser-skill-requests.ts).
export const REQUESTS_TITLE = '会社で使えるようにしてほしい手順'
export const REQUESTS_DESCRIPTION =
  'メンバーが AI に作業をやって見せて、AI が手順にしたものです。［会社で使えるようにする］を押すと、下の手順の文と書き込み先がそのまま会社の Skill として置かれ、同時に承認されます。'
export const REQUESTS_LOAD_FAILED = 'メンバーからの「会社で使えるようにしてほしい手順」を読み込めませんでした。'
export const REQUEST_PRE_APPROVED_LABEL = '前もって承認（実行のたびの確かめのカードを出さない）'
export const REQUEST_FIRST_RUN_NOTE = 'どちらでも、最初の1回の実行の前には確かめのカードが出ます。送る前に人が確かめる決まりの書き込みは、いつも本人が押します。'
export const REQUEST_NOT_REGISTERED = (domain: string) => `サイト「${domain}」は、まだ会社のブラウザ操作の一覧にありません。先に一覧に足すと、使えるようにできます。`

/** A request that takes an approved Skill's place: the approver decides on a change, not on a new one. */
export const REQUEST_REPLACES = 'いま会社で使っている手順を直したものです。［会社で使えるようにする］を押すと、いまの手順と入れ替わります。'
export const REQUEST_STEPS_SUMMARY = '手順の文（SKILL.md）を読む'

// A Skill's steps on 「Skill の承認」 (GET /browser-skill-approvals?steps=): today's text, who changed it when, and the text at approval.
export const SKILL_STEPS_SUMMARY = '手順の文を読む'
export const SKILL_STEPS_LOAD_FAILED = '手順の文を読み込めませんでした。'
export const SKILL_STEPS_NOW_TITLE = 'いまの手順の文'
export const SKILL_STEPS_AT_APPROVAL_TITLE = '承認したときの手順の文'
export const SKILL_STEPS_NOT_KEPT = '承認したときの文は残っていません（これから承認する分から残します）。'
export const SKILL_STEPS_UNREADABLE = '手順の文を読めませんでした。'
export const SKILL_STEPS_TOO_LARGE = '長すぎるので、ここには出していません。'
/** Who changed the steps when (`name` null: no longer a member; `editedBy` null: not known — changed before this was kept). */
export const stepsEditedWords = (editedBy: { name: string | null; wasAdmin: boolean } | null, at: string | null) =>
  editedBy === null || at === null
    ? 'いつ・だれが直したかは分かりません（記録を始める前の版です）。'
    : `${at} に${editedBy.name ?? '（いまはメンバーでない人）'}さん${editedBy.wasAdmin ? '（オーナー・管理者）' : ''}が直しました。`
export const REQUEST_WRITES_TITLE = '書いてよい送り先と回数'
export const requestFromWords = (name: string | null, at: string) => `${name ?? '（いまはメンバーでない人）'}さんから・${at}`

/** Only the requests still waiting for an owner / admin are listed (the decided ones stay in the sender's view). */
export const isOpenRequest = (r: { state: string }) => r.state === 'pending' || r.state === 'writing'

// 「まとめて1回」: which of the writes a person sends may go as a list, by one press (services/browser-skills.ts `markSend`).
export const SENDS_TITLE = '人が押して送る書き込み'
export const SENDS_NOTE =
  '印を付けると、同じ申請が何件もある時に、最初の2件は1件ずつ、残りは表で見て1回で押せるようになります。いつもと違う行は、1件ずつのままです。社外の人に届く物、契約になる物、後で取り消せない物には付けないでください。Skill を承認し直すと、印は外れます。'
export const SEND_MARKED = '表で見て、まとめて押してよい'
export const SEND_UNMARKED = '1件ずつ押す'
export const SEND_MARK_BUTTON = 'まとめて押せるようにする'
export const SEND_UNMARK_BUTTON = '1件ずつに戻す'
export const SEND_UNDO_LABEL = '間違えて送った時に、取り消す所'
export const SEND_UNDO_PLACEHOLDER = '例：申請の一覧の［取り下げる］'
export const sendMarkedBy = (name: string | null, at: string, undoWords: string) => `取り消す所：${undoWords}・${name ?? '（いまはメンバーでない人）'}さんが ${at} に決めました`
export const SEND_IN_HOUSE = '社外の人には届かず、契約にもならないことを確かめました'
