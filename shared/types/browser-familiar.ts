/**
 * A browser send that may leave without the person's press (shared/core/browser-familiar.ts; server
 * services/browser-familiar.ts): what the admin console and the app read. Never a value of a send, never a digest.
 */
/** The company's mark on one send of an approved Skill (`frame`: its place among the Skill's sends, from 1). */
export interface BrowserFreeSendMark { approval: number; frame: number; changing: string[]; undoWords: string; markedAt: string }

/** `POST /browser-send-free-marks`: exactly the approval the admin saw. `inHouse`: they confirmed it stays in the company and is no contract. */
export interface BrowserFreeSendMarkRequest { skill: string; approval: number; frame: number; changing: string[]; undoWords: string; inHouse: true }
export interface BrowserFreeSendMarkEndRequest { approval: number; frame: number }

/** Right after a send the person pressed: whether to ask 「次から、同じ形なら押さずに送りますか？」, and how many it rests on. */
export interface BrowserFreeSendAsk { ask: boolean; count: number }
/** `POST /browser-send-free-permissions`: the person's answer about sends of the shape of that one. */
export interface BrowserFreeSendAnswer { run: string; write: number; answer: 'free' | 'press' }
/** One of the person's own permissions in force. */
export interface BrowserFreeSendPermission { id: string; approval: number; frame: number; undoWords: string; grantedAt: string }
