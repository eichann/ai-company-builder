// The browser operation's cards, loaded when the first one is drawn. A card is one part, whole: the write card's ［申請する］
// comes with what it will send, to whom and in whose name, or not at all.
import { lazyPart } from '../../../shared/ui/lazyPart'

export const BrowserPlanCard = lazyPart(() => import('./BrowserPlanCard').then(m => m.BrowserPlanCard))
export const BrowserInspectionCard = lazyPart(() => import('./BrowserInspectionCard').then(m => m.BrowserInspectionCard))
