/**
 * A browser send that may leave without the person's press (shared/core/browser-familiar.ts; server
 * services/browser-familiar.ts): what the admin console and the app read. Never a value of a send, never a digest.
 */
/** The company's mark on one send of an approved Skill (`frame`: its place among the Skill's sends, from 1). */
export interface BrowserFreeSendMark { approval: number; frame: number; changing: string[]; undoWords: string; markedAt: string }

/** `POST /browser-send-free-marks`: exactly the approval the admin saw. `inHouse`: they confirmed it stays in the company and is no contract; `noMoney`: that none of its fields is an amount. */
export interface BrowserFreeSendMarkRequest { skill: string; approval: number; frame: number; changing: string[]; undoWords: string; inHouse: true; noMoney: true }
export interface BrowserFreeSendMarkEndRequest { approval: number; frame: number }

/** Right after a send the person pressed: whether to ask 「次から、同じ形なら押さずに送りますか？」, and how many it rests on. `again`: they had said yes and it was not used for long: whether it still stands is asked. */
export interface BrowserFreeSendAsk { ask: boolean; count: number; again: boolean }
/** `POST /browser-send-free-permissions`: the person's answer about sends of the shape of that one. */
export interface BrowserFreeSendAnswer { run: string; write: number; answer: 'free' | 'press' }
/** `POST /browser-send-wrongs`, about a send that was pressed or not: it went in as something else (`differs`), or should not have gone (`wrong`). */
export interface BrowserSendWrong { run: string; write: number; said: 'differs' | 'wrong' }
/** One of the person's own permissions. `unused`: not used for long, so it lets nothing leave until they were asked again: never shown as in force. */
export interface BrowserFreeSendPermission { id: string; approval: number; frame: number; undoWords: string; grantedAt: string; unused: boolean }
