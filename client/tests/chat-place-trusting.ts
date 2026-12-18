// For tests of the chat server that are about something else: takes the request's place as it is. The rule that
// decides it in the app (main's places only) is electron/features/chat/place.ts, tested in chat-place.test.ts.
import type { ChatPlace, ChatPlaceRequest } from '../electron/chat-server'

export const trustingChatPlace = async (request: ChatPlaceRequest): Promise<ChatPlace> => ({
  companyId: request.companyId as string,
  companyRoot: request.companyRootPath as string,
  workingDirectory: request.workingDirectory as string,
})
