/**
 * DEMO ONLY. `PluginFrameView` with the demo's bridge (`demo-bridge.ts`): the same sandboxed iframe
 * (`sandbox="allow-scripts"`, `allow=""`, no referrer), the same one-time hand-over; the only
 * difference is that PROPOSED ops are answered on the demo path. Once the proposed ops are decided,
 * this file goes and the page uses the real `PluginFrame`.
 */
import { useCallback, useRef } from 'react'
import type { BridgeUiOpenArgs, PluginBridgeAnswer } from '../../../shared/plugin-bridge-ops'
import type { BridgeFrameContext, PluginPackageRef } from '../../../shared/plugin-bridge'
import { callPluginBridge } from '../../../src/features/plugins/api'
import { useLatestRef } from '../../../src/shared/hooks/useLatestRef'
import { createDemoBridge } from './demo-bridge'

interface Props {
  companyId: string
  plugin: PluginPackageRef
  src: string
  title: string
  context?: BridgeFrameContext
  className?: string
  onOpen: (target: BridgeUiOpenArgs) => PluginBridgeAnswer | Promise<PluginBridgeAnswer>
  /** PROPOSED ops (demo path only). */
  proposed: (op: string, args: Record<string, unknown>) => Promise<PluginBridgeAnswer>
  /** Which op names are PROPOSED (default: the roadmap demo's). */
  proposedOps?: ReadonlySet<string>
}

export function DemoPluginFrame({ companyId, plugin, src, title, context, className, onOpen, proposed, proposedOps }: Props) {
  const latest = useLatestRef({ companyId, plugin, onOpen, proposed, context, proposedOps })
  const host = useRef<ReturnType<typeof createDemoBridge> | null>(null)
  const frame = useRef<HTMLIFrameElement | null>(null)
  const attach = useCallback((node: HTMLIFrameElement | null) => {
    if (node) {
      frame.current = node
      host.current = createDemoBridge({
        call: (op, args) => callPluginBridge(latest.current.companyId, latest.current.plugin, op, args),
        open: target => latest.current.onOpen(target),
        proposed: (op, args) => latest.current.proposed(op, args),
        context: latest.current.context,
        proposedOps: latest.current.proposedOps,
      })
      return
    }
    host.current?.close()
    host.current = null
    frame.current = null
  }, [latest])
  return (
    <iframe ref={attach} src={src} title={title} className={className} sandbox="allow-scripts" allow="" referrerPolicy="no-referrer"
      onLoad={() => { host.current?.handOver(frame.current?.contentWindow) }} />
  )
}
