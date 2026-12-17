/**
 * DEMO ONLY. The roadmap demo's bridge: the REAL host (`createBridgeHost`: one port,
 * parseBridgeMessage, BUSY, ui.open to the core screen, today's ops to main) with one thing put in
 * front of it — a call whose op is a PROPOSED op (`proposed-ops.ts`) is answered here instead.
 * Every other message goes to the real host unchanged, so today's ops keep every check they have.
 * Remove this file (and use PluginFrame) once the proposed ops are decided.
 */
import { createBridgeHost, type BridgeHostDeps, type FrameTarget } from '../../../src/features/plugins/bridge-host'
import type { PluginBridgeAnswer } from '../../../shared/plugin-bridge-ops'
import { bridgeHello } from '../../../shared/plugin-bridge'
import { PROPOSED_OP_NAMES } from './proposed-ops'

export interface DemoBridgeDeps extends BridgeHostDeps {
  /** A PROPOSED op (demo path only). */
  proposed: (op: string, args: Record<string, unknown>) => Promise<PluginBridgeAnswer>
  /** Which op names are PROPOSED (default: this folder's list; the 開発の地図 demo passes its own). */
  proposedOps?: ReadonlySet<string>
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export function createDemoBridge(deps: DemoBridgeDeps) {
  let frameSide: MessagePort | null = null
  let realSide: MessagePort | null = null
  let handed = false

  // The real host hands its port to this stand-in instead of the frame; messages are relayed both ways.
  const real = createBridgeHost(deps)
  const relay: FrameTarget = {
    postMessage(_message, _origin, transfer) {
      realSide = transfer[0] as MessagePort
      realSide.onmessage = e => frameSide?.postMessage(e.data)
    },
  }

  return {
    handOver(frame: FrameTarget | null | undefined): boolean {
      if (handed || !frame) return false
      handed = true
      real.handOver(relay)
      const channel = new MessageChannel()
      frameSide = channel.port1
      frameSide.onmessage = (event: MessageEvent) => {
        const m = event.data
        if (isObj(m) && typeof m.op === 'string' && (deps.proposedOps ?? PROPOSED_OP_NAMES).has(m.op)) {
          const id = m.id
          const args = isObj(m.args) ? m.args : {}
          void deps.proposed(m.op, args)
            .catch((): PluginBridgeAnswer => ({ ok: false, error: { code: 'FAILED', message: 'the call failed' } }))
            .then(answer => frameSide?.postMessage({ id, ...answer }))
          return
        }
        realSide?.postMessage(m)
      }
      frame.postMessage(bridgeHello(deps.context), '*', [channel.port2])
      return true
    },
    close(): void {
      real.close()
      if (frameSide) { frameSide.onmessage = null; frameSide.close() }
      if (realSide) { realSide.onmessage = null; realSide.close() }
      frameSide = null
      realSide = null
    },
  }
}
