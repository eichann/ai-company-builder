// The fictional company of the 「サイトを使えるようにする」 previews and tests: two unlike sites (one asks to change, one only to look).
import type { BrowserAccessAsk, BrowserAccessPreview, BrowserAccessRequestView, BrowserAccessSite } from '../../../../shared/types/browser-access-requests'

export const ACCESS_ID = `bar_${'a'.repeat(32)}`
export const ASKS: BrowserAccessAsk[] = [
  { address: 'https://supplies.midori.example/orders?new=1', level: 'write', purpose: '備品の注文を毎週入力するため' },
  { address: 'https://training.sakura.example/', level: 'read', purpose: '研修の申し込み状況を確かめるため' },
]
const HOSTS = ['supplies.midori.example', 'training.sakura.example']
const site = (i: number, over: Partial<BrowserAccessSite> = {}): BrowserAccessSite => ({
  host: HOSTS[i], level: ASKS[i].level, purpose: ASKS[i].purpose, siteLevel: null, personLevel: 'read', ready: false, opensToAll: true, alike: [], otherLetters: false, ...over,
})
export const accessPreview = (which: number[] = [0], over: Partial<BrowserAccessPreview> = {}): BrowserAccessPreview => ({
  sites: which.map(i => site(i)), pc: { label: null, state: 'none', stoppedBefore: null }, stops: [{ code: 'no-pc', words: '使う PC がまだ登録されていません。' }], ready: false, seen: 'seen-1', decides: false, ...over,
})
export const accessRequest = (which: number[] = [0], over: Partial<BrowserAccessRequestView> = {}): BrowserAccessRequestView => ({
  id: ACCESS_ID, state: 'pending', requestedBy: { userId: 'u-hana', name: '山田 花' }, requestedAt: '2026-12-26T01:00:00.000Z', decidedBy: null, decidedAt: null, mine: false,
  asks: which.map(i => ({ host: HOSTS[i], level: ASKS[i].level, purpose: ASKS[i].purpose })),
  card: { sites: which.map(i => site(i)), pc: { label: '山田さんの MacBook', state: 'pending', stoppedBefore: null }, stops: [], ready: false, seen: 'card-1' }, ...over,
})
export const appliedBy = (name: string, over: Partial<BrowserAccessRequestView> = {}): Partial<BrowserAccessRequestView> =>
  ({ state: 'applied', decidedBy: { userId: 'u-boss', name }, decidedAt: '2026-12-26T02:00:00.000Z', card: null, ...over })
export { site as accessSite }
