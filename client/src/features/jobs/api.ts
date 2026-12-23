// Settings → 「自動の仕事」's access to the main process (src/shared/ipc/electron-api.ts): small ports,
// each function taking its port last (default window.electronAPI). Main asks the company server with
// the member's session.
import type { ElectronPort } from '../../shared/ipc/electron-api'
import type { SetWatchChoice } from '../../../shared/job-proposals'

/** The jobs the member is responsible for. */
export type JobsReads = ElectronPort<'getMyJobs'>
/** Their occurrences this PC may run now (the AI turn runner's queue; main remembers them for the claim). */
export type JobTurnReads = ElectronPort<'listJobTurns'>
/** The member's event-started outside works this PC may run now (server outside-works.md; main remembers them for the claim). */
export type OutsideWorkTurnReads = ElectronPort<'listOutsideWorkTurns'>
/** The member's outside works and their 「片付け」 (server outside-works.md). */
export type OutsideWorksPort = ElectronPort<'getMyOutsideWorks' | 'closeOutsideWork'>
/** The member's own acts on them: accepting, pausing, resuming (kept on the server). */
export type JobsWrites = ElectronPort<'acceptJob' | 'pauseJob' | 'resumeJob' | 'rewatchJob'>
/** The event occurrences this PC's AI ran for the member (stage 4b-2, D11). */
export type JobOccurrenceReads = ElectronPort<'getMyJobOccurrences'>
/** 「もう一度」 and 「後始末」 on them (the server decides who may and when). */
export type JobOccurrenceWrites = ElectronPort<'retryJobOccurrence' | 'reconcileJobOccurrence'>
/** A correction of a set watch's judgement (［まだ早かった］ / ［作ってもらう］; kept on the server with the occurrence). */
export type JobFeedbackWrites = ElectronPort<'sendJobFeedback'>
/** An event job's next watched やること: the member's own open ones (stage 4a ①). */
export type WatchReads = ElectronPort<'getWatchChoices'>

export function getMyJobs(companyId: string, reads: JobsReads = window.electronAPI) {
  return reads.getMyJobs(companyId)
}

export function listJobTurns(companyId: string, reads: JobTurnReads = window.electronAPI) {
  // A window without it (a preview page, an older preload) runs no jobs.
  return reads.listJobTurns?.(companyId) ?? Promise.resolve([])
}

export function listOutsideWorkTurns(companyId: string, reads: OutsideWorkTurnReads = window.electronAPI) {
  // A window without it (a preview page, an older preload) runs no outside works.
  return reads.listOutsideWorkTurns?.(companyId) ?? Promise.resolve([])
}

export function acceptJob(companyId: string, jobId: string, version: number, fingerprint: string, writes: JobsWrites = window.electronAPI) {
  return writes.acceptJob(companyId, jobId, version, fingerprint)
}

export function pauseJob(companyId: string, jobId: string, writes: JobsWrites = window.electronAPI) {
  return writes.pauseJob(companyId, jobId)
}

export function resumeJob(companyId: string, jobId: string, writes: JobsWrites = window.electronAPI) {
  return writes.resumeJob(companyId, jobId)
}

export function getWatchChoices(companyId: string, text: string, reads: WatchReads = window.electronAPI) {
  return reads.getWatchChoices(companyId, text)
}

export function rewatchJob(companyId: string, jobId: string, version: number, recordId: string, writes: JobsWrites = window.electronAPI) {
  return writes.rewatchJob(companyId, jobId, version, recordId)
}

export function getMyJobOccurrences(companyId: string, reads: JobOccurrenceReads = window.electronAPI) {
  return reads.getMyJobOccurrences(companyId)
}

export function retryJobOccurrence(companyId: string, jobId: string, occurrenceId: string, writes: JobOccurrenceWrites = window.electronAPI) {
  return writes.retryJobOccurrence(companyId, jobId, occurrenceId)
}

export function reconcileJobOccurrence(companyId: string, jobId: string, occurrenceId: string, key: string, done: boolean, seen: string | undefined, writes: JobOccurrenceWrites = window.electronAPI) {
  return writes.reconcileJobOccurrence(companyId, jobId, occurrenceId, key, done, seen)
}

export function sendJobFeedback(companyId: string, occurrenceId: string, kind: 'too_early' | 'made_anyway', writes: JobFeedbackWrites = window.electronAPI) {
  return writes.sendJobFeedback(companyId, occurrenceId, kind)
}

/** The member's own proposals (「AIへの相談」から自動の仕事, jobs.md "Member proposals") and their 「取り下げる」. */
export type JobProposalReads = ElectronPort<'getMyJobProposals'>
export type JobProposalWrites = ElectronPort<'withdrawJobProposal'>

export function getMyJobProposals(companyId: string, reads: JobProposalReads = window.electronAPI) {
  return reads.getMyJobProposals(companyId)
}

export function withdrawMyJobProposal(companyId: string, proposalId: string, writes: JobProposalWrites = window.electronAPI) {
  return writes.withdrawJobProposal(companyId, proposalId)
}

/**
 * 「見張りを足す」 (4b-4 PR6b): the department Skills the member reads, a set watch's candidate from their choices, and the same
 * 「これで管理者に出す」 / 「やめる」 as a chat card's (the server builds and decides everything).
 */
export type SetWatchAddPort = ElectronPort<'getSetWatchSkills' | 'createSetWatchCandidate' | 'submitJobProposal' | 'discardJobCandidate'>

export function getSetWatchSkills(companyId: string, port: SetWatchAddPort = window.electronAPI) {
  return port.getSetWatchSkills(companyId)
}

export function createSetWatchCandidate(companyId: string, choice: SetWatchChoice, port: SetWatchAddPort = window.electronAPI) {
  return port.createSetWatchCandidate(companyId, choice)
}

export function submitSetWatchCandidate(companyId: string, candidateId: string, fingerprint: string, port: SetWatchAddPort = window.electronAPI) {
  return port.submitJobProposal(companyId, candidateId, fingerprint)
}

export function discardSetWatchCandidate(companyId: string, candidateId: string, port: SetWatchAddPort = window.electronAPI) {
  return port.discardJobCandidate(companyId, candidateId)
}

export function getMyOutsideWorks(companyId: string, port: OutsideWorksPort = window.electronAPI) {
  // A window without it (a preview page, an older preload): none.
  return port.getMyOutsideWorks?.(companyId) ?? Promise.resolve({ success: true as const, works: [] })
}

export function closeOutsideWork(companyId: string, workId: string, port: OutsideWorksPort = window.electronAPI) {
  return port.closeOutsideWork(companyId, workId)
}

/** クラウド実行 Level 2: the 「自動」 job runs this PC holds now, and ［クラウドで続ける］ for one. */
export type JobCloudPort = ElectronPort<'listContinuableJobRuns' | 'handJobRunToCloud'>
export function listContinuableJobRuns(companyId: string, port: JobCloudPort = window.electronAPI) {
  return port.listContinuableJobRuns(companyId)
}
export function handJobRunToCloud(companyId: string, occurrenceId: string, port: JobCloudPort = window.electronAPI) {
  return port.handJobRunToCloud(companyId, occurrenceId)
}

/** The member's 「AI が自動で進める」 (a job that starts on this PC waits for it): read just after 受け取る, and turned on by their press. */
export type AutoRunPort = ElectronPort<'getWorkSwitches' | 'setWorkSwitch'>
export function getAutoRun(companyId: string, port: AutoRunPort = window.electronAPI) {
  // A window without it (a preview page, an older preload): not read, so the condition is said, not judged.
  return (port.getWorkSwitches?.(companyId) ?? Promise.resolve(null)).then(r => (r?.success ? r.switches.autoRun : null), () => null)
}
export function turnOnAutoRun(companyId: string, port: AutoRunPort = window.electronAPI) {
  return port.setWorkSwitch(companyId, 'autoRun', true).catch(() => null)
}
