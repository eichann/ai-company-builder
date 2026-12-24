/**
 * Where a playing demo is, as its guide says it (`export-demo`'s trial and `beside` read it the same way): the step, what
 * it says, and whether it has settled. A step that plays a site sample (site/window.ts) has settled once that window is
 * done or waits for the person's press, and has failed when the window has.
 */
import type { Page } from '@playwright/test'

export interface GuideNow { count: string; title: string; check: string; state: string | undefined; ended: boolean }

export const guideNow = (page: Page): Promise<GuideNow> => page.evaluate(() => {
  // No named function in here: tsx marks names with a helper the page does not have.
  const [count, title, check] = ['step-count', 'step-title', 'check'].map(id => document.getElementById(id)?.textContent ?? '')
  const state = document.getElementById('check')?.dataset.state
  // The end is the guide's own words (a step may be titled anything, 「おしまい」 included).
  const ended = check === 'デモはここまでです'
  const site = document.documentElement.dataset
  if (ended || state !== 'ok' || !document.getElementById('acb-demo-sites')) return { count, title, check, state, ended }
  if (site.acbDemoSiteStep !== String(Number.parseInt(count, 10) - 1) || site.acbDemoSite === 'working') return { count, title, check, state: 'wait', ended }
  return site.acbDemoSite === 'ng' ? { count, title, check: `見本の画面が止まりました（${site.acbDemoSiteProblem ?? ''}）`, state: 'ng', ended } : { count, title, check, state, ended }
})
