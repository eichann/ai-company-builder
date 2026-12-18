/**
 * The words of a handed consultation's report (`tomari-report.ts`), apart so they load with the report's line
 * (`LazyTomariResults.tsx`), not at the app's start.
 */
import type { TomariReport, TomariReportNeedKind, TomariReportState } from './tomari-report'

export const TOMARI_REPORT_WORDS = Object.freeze({
  state: { finished: '終わった', stopped: '止まった', needsYou: 'あなたが要る' } as Readonly<Record<TomariReportState, string>>,
  need: {
    // The AI asking to run a tool is 許可 (the consultation's own word); 承認 is a business approval (承認のお願い): audit 12-17 L01.
    approval: (n: number) => `許可${n}件`,
    question: () => '質問',
    check: () => '確認',
    card: (n: number) => `カード${n}件`,
  } as Readonly<Record<TomariReportNeedKind, (n: number) => string>>,
  outputs: (n: number, more: boolean) => `作ったもの${n}件${more ? '以上' : ''}`,
  label: '渡した相談の結果',
})

/** The report as one short line (the list's tag, a screen reader's label): 「あなたが要る・許可1件・作ったもの2件」. */
export function tomariReportLine(report: TomariReport): string {
  const parts = [TOMARI_REPORT_WORDS.state[report.state], ...report.needs.map(n => TOMARI_REPORT_WORDS.need[n.kind](n.count))]
  if (report.outputs.count > 0 || report.outputs.more) parts.push(TOMARI_REPORT_WORDS.outputs(report.outputs.count, report.outputs.more))
  return parts.join('・')
}
