// The main process's side of the IPC contract (shared/ipc-contract.ts): a
// registrar whose `handle` / `on` accept only the contract's channels, and
// check each handler's parameters and result against them at compile time.
//
// No Electron import: the shell (main.ts) wraps Electron's ipcMain with
// `typedIpc(ipcMain)`, and code that registers handlers depends only on the
// `IpcRegistrar` interface — under test it is the fake ipcMain, and another
// shell would wrap its own IPC the same way.
//
// Register handlers as `ipc.handle('channel', (event, ...) => ...)` with the
// channel as a string literal: tests/ipc-harness reads the registrations from
// the source (the variable must be named `ipc` or `ipcMain`).

import type {
  EventChannel, EventPayload, InvokeArgs, InvokeChannel, InvokeResult, SendArgs, SendChannel, SyncArgs, SyncChannel, SyncResult,
} from '../../shared/ipc-contract'

/** The renderer (window) an IPC message came from, as handlers use it. */
export interface IpcSender {
  readonly id: number
  isDestroyed(): boolean
  send<C extends EventChannel>(channel: C, ...payload: EventPayload<C>): void
}

/** What an ipcMain.handle handler receives first. */
export interface IpcInvokeEvent { sender: IpcSender }
/** What an ipcMain.on listener receives first; a sendSync listener answers through `returnValue`. */
export interface IpcMessageEvent { sender: IpcSender; returnValue: unknown }

type MaybePromise<T> = T | Promise<T>

export interface IpcRegistrar<HandleEvent = IpcInvokeEvent, MessageEvent = IpcMessageEvent> {
  /** ipcRenderer.invoke(channel, ...args) answers what `handler` returns (or throws). */
  handle<C extends InvokeChannel>(channel: C, handler: (event: HandleEvent, ...args: InvokeArgs<C>) => MaybePromise<InvokeResult<C>>): void
  /** ipcRenderer.send(channel, ...args). */
  on<C extends SendChannel>(channel: C, listener: (event: MessageEvent, ...args: SendArgs<C>) => void): void
  /** ipcRenderer.sendSync(channel, ...args) returns what the listener puts in `event.returnValue`. */
  on<C extends SyncChannel>(channel: C, listener: (event: MessageEvent & { returnValue: SyncResult<C> }, ...args: SyncArgs<C>) => void): void
}

/** The part of Electron's ipcMain the registrar needs. */
export interface IpcMainLike<HandleEvent, MessageEvent> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handle(channel: string, handler: (event: HandleEvent, ...args: any[]) => unknown): void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(channel: string, listener: (event: MessageEvent, ...args: any[]) => void): unknown
}

/**
 * Optional timing of invoke handlers (the startup timeline, services/startup-timeline.ts): while `active()`,
 * each answered call's time in main is told by channel name only (never its arguments or result).
 */
export interface IpcTiming {
  active(): boolean
  now(): number
  call(channel: string, durationMs: number): void
}

function timed(channel: string, handler: (...args: unknown[]) => unknown, timing: IpcTiming) {
  return (...args: unknown[]) => {
    if (!timing.active()) return handler(...args)
    const start = timing.now()
    const done = () => timing.call(channel, timing.now() - start)
    let result: unknown
    try { result = handler(...args) } catch (error) { done(); throw error }
    if (result instanceof Promise) return result.finally(done)
    done()
    return result
  }
}

/** Type the given ipcMain against the contract. Registers nothing by itself. */
export function typedIpc<HandleEvent, MessageEvent>(ipcMain: IpcMainLike<HandleEvent, MessageEvent>, timing?: IpcTiming): IpcRegistrar<HandleEvent, MessageEvent> {
  return {
    handle: (channel, handler) => {
      const plain = handler as (event: HandleEvent, ...args: unknown[]) => unknown
      ipcMain.handle(channel, timing ? timed(channel, plain as (...args: unknown[]) => unknown, timing) as typeof plain : plain)
    },
    on: ((channel: string, listener: (event: MessageEvent, ...args: unknown[]) => void) => { ipcMain.on(channel, listener) }) as IpcRegistrar<HandleEvent, MessageEvent>['on'],
  }
}
