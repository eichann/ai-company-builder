// What a conversation offers 「仕事の説明」's small entrance (offer.tsx): the feature switch, and its ordinary send for
// a pressed card. Separate from the components so the renderer's fast-refresh rule holds.
import { createContext } from 'react'

/** What the conversation offers this module: the feature switch, and its ordinary send for a pressed card. */
export interface WorkStoryOfferActions {
  enabled: boolean
  /** Sends fixed words beside the member's draft; true once the consultation took them, false when nothing went. */
  say?: (text: string) => Promise<boolean>
}

export const WorkStoryOfferContext = createContext<WorkStoryOfferActions>({ enabled: false })
