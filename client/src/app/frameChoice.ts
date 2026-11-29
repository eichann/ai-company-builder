// Which frame arranges the main screen on this PC (renderer-structure.md "The frame"): the new one
// (destinations, UX stage 5) by default during the four weeks both are kept, the classic one on request.
// Kept in this PC's localStorage only: nothing goes to the server or the company folder.

export type AppFrame = 'classic' | 'destinations'

export const APP_FRAME_KEY = 'appFrame'
/** The owner's decision for the four weeks: the new frame first, the classic one a switch away. */
export const DEFAULT_FRAME: AppFrame = 'destinations'

type ReadStore = Pick<Storage, 'getItem'>
type WriteStore = Pick<Storage, 'setItem'>

/** What was saved, read as a frame: anything else (nothing, another word, an older value) is the default. */
export function parseFrameChoice(raw: string | null | undefined): AppFrame {
  return raw === 'classic' || raw === 'destinations' ? raw : DEFAULT_FRAME
}

/** The frame this PC chose; storage missing or unreadable (a locked profile) → the default. */
export function readFrameChoice(store: ReadStore | undefined): AppFrame {
  try {
    return parseFrameChoice(store?.getItem(APP_FRAME_KEY))
  } catch {
    return DEFAULT_FRAME
  }
}

/** Saves the choice; false when storage refused (the screen still switches for this session). */
export function writeFrameChoice(store: WriteStore | undefined, frame: AppFrame): boolean {
  try {
    if (!store) return false
    store.setItem(APP_FRAME_KEY, frame)
    return true
  } catch {
    return false
  }
}

/** The one switch in the member's menu: what pressing it does, in plain words, and the frame it gives. */
export function frameSwitch(current: AppFrame): { label: string; to: AppFrame } {
  return current === 'destinations'
    ? { label: '前の画面の形に戻す', to: 'classic' }
    : { label: '新しい画面の形にする', to: 'destinations' }
}
