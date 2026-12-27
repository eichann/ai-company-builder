// The card's access to the main process (client/shared/work-story-card.ts).
import type { ElectronPort } from '../../shared/ipc/electron-api'
import type { MeetingInviteChoicesResult } from '../../../shared/minutes-app'
import type { StoryPress } from '../../../shared/work-story-card'

export function storyCard(companyId: string, storyId: string, press: StoryPress, port: ElectronPort<'workStoryCard'> = window.electronAPI) {
  return port.workStoryCard(companyId, storyId, press)
}

/** The groups and departments the member may hand it to (the server decides). */
export async function receiverSets(companyId: string, storyId: string, port: ElectronPort<'getInviteChoices'> = window.electronAPI): Promise<Extract<MeetingInviteChoicesResult, { success: true }> | null> {
  const r = await port.getInviteChoices(companyId, storyId).catch(() => null)
  return r?.success ? r : null
}

/** The story may have changed: the server's signal of the member's records. */
export function onStoriesChanged(listener: (change: { companyId: string }) => void, port: ElectronPort<'onRecordsChanged'> = window.electronAPI) {
  return port.onRecordsChanged(listener)
}
