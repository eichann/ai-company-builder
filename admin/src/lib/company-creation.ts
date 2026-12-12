// Who is offered 「会社を作成」: creating a company is the server operators' work
// (COMPANY_CREATION_POLICY=operator; the first company of a fresh server is the
// exception). The server answers it per account in GET /api/me
// (`canCreateCompany`, the same check POST /api/companies makes); the console
// only hides what the server would refuse.
import { recordSwitchDefaultsApi, type User } from './api'
import type { RecordSwitchSet } from '../../../shared/core/record-switches'

/** Hidden only when the server says this account may not; an older server's answer lacks the field. */
export function offersCompanyCreation(user: User | null): boolean {
  return user?.canCreateCompany !== false
}

/** For someone who may not create a company: how to get into one. */
export const NOT_A_MEMBER_YET =
  '会社に参加するには、届いた招待リンクを開いてください。招待が届いていない場合は、会社の管理者かサービスの運用担当者にお問い合わせください。'

// 「最初の形」 (design 「左レールと記録のオンオフ」 4-2): what a new company's members see before they choose, picked when
// the company is made. Stored as the company's 「使う記録」 最初の値 (`record-switch-defaults`); nothing set = all on.
// An existing company is never touched: only the form that creates one sends it.

export type StartingShape = 'focus' | 'all'

/** 業務に集中: とまり・受け箱｜業務プラグイン｜ファイル・Skill・探す. 会議 is read behind the screen for the business plugins. */
export const STARTING_SHAPES: Record<StartingShape, { label: string; help: string; defaults: RecordSwitchSet }> = {
  focus: {
    label: '業務に集中',
    help: 'Slack や Asana などをもう使っている会社向けです。「やること」「連絡」「会議の記録」は最初は出しません（会議は業務のために画面に出さずに読みます）。',
    defaults: { tasks: 'off', meetings: 'hidden', messages: 'off', replyRequests: 'off', decisions: 'off', projects: 'off' },
  },
  all: {
    label: '全部使う',
    help: 'やることや連絡の管理も ACB にまとめたい会社向けです。すべてのメニューを最初から出します。',
    defaults: {},
  },
}

/** Sends the shape's 最初の値 to a company just made, one switch at a time; the first refusal stops it (the caller says so). */
export async function applyStartingShape(companyId: string, shape: StartingShape): Promise<void> {
  for (const [which, value] of Object.entries(STARTING_SHAPES[shape].defaults) as Array<[keyof RecordSwitchSet, NonNullable<RecordSwitchSet[keyof RecordSwitchSet]>]>) {
    await recordSwitchDefaultsApi.set(companyId, which, value)
  }
}
