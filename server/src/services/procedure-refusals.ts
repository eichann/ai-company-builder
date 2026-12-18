/**
 * A pinned procedure's refusals (plugin-steps.md "Pinned per work", outside-works.md "The procedure"): a leaf both
 * a business plugin's steps and an outside work's run answer with, so neither service imports the other for them.
 */
export const PROCEDURE_STOPPED = { error: 'この手順は運用担当者が止めています', code: 'PROCEDURE_STOPPED' } as const
export const PROCEDURE_UNAVAILABLE = {
  error: 'この仕事が使う手順の版がもう使えません。運用担当者に確かめてもらってください', code: 'PROCEDURE_UNAVAILABLE',
} as const
