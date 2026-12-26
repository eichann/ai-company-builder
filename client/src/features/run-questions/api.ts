// 「人に聞いて続ける」's access to the main process (src/shared/ipc/electron-api.ts; client/shared/run-questions.ts).
import type { ElectronPort } from '../../shared/ipc/electron-api'
import type { RunQuestionPress } from '../../../shared/run-questions'

export function runQuestion(companyId: string, questionId: string, press: RunQuestionPress, port: ElectronPort<'runQuestion'> = window.electronAPI) {
  return port.runQuestion(companyId, questionId, press)
}

/** Main read 決めること again, and what it says changed: the questions are part of it. */
export function onQuestionsChanged(listener: (change: { companyId: string }) => void, port: ElectronPort<'onDecideChanged'> = window.electronAPI) {
  return port.onDecideChanged(listener)
}
