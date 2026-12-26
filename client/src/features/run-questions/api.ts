// 「人に聞いて続ける」's access to the main process (src/shared/ipc/electron-api.ts; client/shared/run-questions.ts).
import type { ElectronPort } from '../../shared/ipc/electron-api'
import type { RunQuestionPress } from '../../../shared/run-questions'

export function runQuestion(companyId: string, questionId: string, press: RunQuestionPress, port: ElectronPort<'runQuestion'> = window.electronAPI) {
  return port.runQuestion(companyId, questionId, press)
}

export function myQuestions(companyId: string, port: ElectronPort<'myRunQuestions'> = window.electronAPI) {
  return port.myRunQuestions(companyId)
}

/** A question may have changed: the server's signal of the member's records, or a look that found other notices. */
export function onQuestionsChanged(listener: (change: { companyId: string }) => void, port: ElectronPort<'onRecordsChanged' | 'onNotificationsChanged'> = window.electronAPI) {
  const stops = [port.onRecordsChanged(listener), port.onNotificationsChanged(listener)]
  return () => { stops.forEach(stop => stop?.()) }
}
