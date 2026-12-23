import { PuzzlePiece } from '@phosphor-icons/react'
import { useCallback, useRef, useState } from 'react'
import { PRESS_NEEDS_UI_APP, type BridgeFrameOpen, type PluginBridgeAnswer } from '../../../../shared/plugin-bridge-ops'
import { PLUGIN_NEEDS_APP_TEXT, PLUGIN_PART_MISSING_TEXT } from '../../../../shared/plugin-screens'
import { pluginFrameUrl, type BridgeFrameContext, type PluginPackageRef } from '../../../../shared/plugin-bridge'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import { callPluginBridge, openPluginOutside, type PluginBridgePort } from '../api'
import { confirmSheetAnswer, openConfirmSheet } from '../confirm-sheet'
import { pressedAndSeen } from '../pressed'
import { createBridgeHost, type BridgeHost, type DemoStandIns, type MissingOp } from '../bridge-host'
import { screenEventsAfter, screenGone, screenSaid } from '../../../shared/lib/screenContext'
import { runCommand } from '../../../shared/commands/commands'

interface Props {
  companyId: string
  plugin: PluginPackageRef
  /** The package's `ui.app` (`PluginScreens.uiApp`): from 3 on, what changes something needs the person's press. */
  uiApp: number
  /** The package's `ui/` file the declaration names (`ui.tab.entry`, a record section's `entry`); null: this app cannot show it. */
  entry: string | null
  /** The frame's accessible name (the tab's or section's label). */
  title: string
  /** `ui.open`: the core app opens it (only what the person may open there). */
  onOpen: (target: BridgeFrameOpen) => PluginBridgeAnswer | Promise<PluginBridgeAnswer>
  /** Where it is shown (A6's slots), handed in the hello; fixed for the frame's life. */
  context?: BridgeFrameContext
  className?: string
  port?: PluginBridgePort
  /** Preview pages only: where the `acb-plugin://` address is served (Chromium there cannot load the scheme). */
  frameUrl?: (src: string) => string
  /** The kit's one-file demo only: ops this app does not have yet, answered by the page (bridge-host.ts `demoStandIns`). */
  demoStandIns?: DemoStandIns
}

/** A calm line where a plugin's screen cannot be shown (no alarm: the rest of the app works). */
export function PluginCalmMessage({ text }: { text: string }) {
  return (
    <div role="status" className="flex h-full min-h-20 items-center justify-center gap-2 px-6 text-center text-small text-text-muted">
      <PuzzlePiece size={14} />{text}
    </div>
  )
}

/**
 * A plugin's screen (plugin-frame.md): its `ui/` page in a sandboxed frame,
 * talking only through the bridge handed over once. One frame per page: a
 * new plugin or entry mounts a new frame (a frame showing a plugin's page
 * may not navigate), so the bridge is never handed twice to one frame.
 */
export function PluginFrame(props: Props) {
  if (props.entry === null) return <div className={props.className}><PluginCalmMessage text={PLUGIN_NEEDS_APP_TEXT} /></div>
  const src = pluginFrameUrl(props.plugin, props.entry)
  if (!src) return <div className={props.className} role="status">この画面は表示できません。</div>
  // A new place (another record, another file, a preview's new copy of the page) is a new frame: its hello is handed once.
  const at = props.frameUrl ? props.frameUrl(src) : src
  return <PluginFrameView key={`${at}#${JSON.stringify(props.context ?? null)}`} {...props} src={at} />
}

/**
 * The frame itself, for a given address (the preview page passes its own).
 * `sandbox="allow-scripts"` only: no `allow-same-origin` (the page gets an
 * opaque origin: no storage, cookies or the app's window), no popups, forms,
 * top navigation or downloads; `allow=""` grants no device or feature.
 */
export function PluginFrameView({ companyId, plugin, uiApp, title, onOpen, context, className, port, src, demoStandIns }: Props & { src: string }) {
  const latest = useLatestRef({ companyId, plugin, onOpen, port, context })
  const host = useRef<BridgeHost | null>(null)
  const frame = useRef<HTMLIFrameElement | null>(null)
  const [missing, setMissing] = useState<MissingOp | null>(null)
  // This frame's key for what its screen says it shows (screenContext.ts), for exactly the frame's life.
  const [sayer] = useState(() => Symbol('plugin-frame'))

  // A callback ref, not an effect: the host lives exactly as long as the frame element.
  const attach = useCallback((node: HTMLIFrameElement | null) => {
    if (node) {
      frame.current = node
      host.current = createBridgeHost({
        // Only on a person's press on a screen they see: never on the screen's load, a timer, or from a hidden tab.
        pressed: () => pressedAndSeen(node),
        // The frame's package, as this app verified it: fixed for the frame's life (a new package is a new frame).
        pressFirst: uiApp >= PRESS_NEEDS_UI_APP,
        call: async (op, args, pressed) => {
          const now = latest.current
          // `ui.confirm`: ACB's own card for the run's mail draft opens here (the inbox's; only the person's press sends),
          // unless the frame went away, or showed another company or plugin, while main was asked.
          const answer = await callPluginBridge(now.companyId, now.plugin, op, args, now.port, pressed)
          const same = () => node.isConnected && latest.current.companyId === now.companyId && latest.current.plugin.id === now.plugin.id
          return confirmSheetAnswer(op, answer, sheet => same() && openConfirmSheet(sheet))
        },
        open: target => latest.current.onOpen(target),
        openOutside: {
          open: recordId => {
            const now = latest.current
            return openPluginOutside(now.companyId, now.plugin, recordId, now.port)
          },
        },
        makeDocument: args => latest.current.onOpen({ target: 'new_document', plugin: latest.current.plugin, ...args }),
        // ACB's own window for the member's mail (the inbox's card): it reads the mail with their session, and only their press sends.
        openMail: ({ recordId }) => { void runCommand('card.open', { kind: 'mail', id: recordId }).catch(() => {}) },
        screenContext: said => {
          const now = latest.current
          screenSaid(sayer, {
            companyId: now.companyId, via: { pluginId: now.plugin.id, version: now.plugin.version }, context: said,
            // Hidden (a left tab not chosen, display: none above it) or gone: not what the person looks at.
            onView: () => node.isConnected && node.checkVisibility(),
          })
        },
        consultEvents: after => screenEventsAfter(sayer, after),
        context: latest.current.context,
        onMissing: where => setMissing(was => was ?? where),
        ...(demoStandIns ? { demoStandIns } : {}),
      })
      return
    }
    screenGone(sayer)
    host.current?.close()
    host.current = null
    frame.current = null
  }, [latest, sayer, demoStandIns, uiApp])

  // The line comes above the frame; the frame itself stays the same element, so the screen goes on.
  return (
    <div className={className}>
      <div className="flex h-full flex-col">
        {missing && <p role="status" className="px-3 py-1.5 text-small text-text-muted">{PLUGIN_PART_MISSING_TEXT[missing]}</p>}
        <iframe
          key="frame"
          ref={attach}
          src={src}
          title={title}
          className="block min-h-0 w-full flex-1 border-0"
          sandbox="allow-scripts"
          allow=""
          referrerPolicy="no-referrer"
          onLoad={() => { host.current?.handOver(frame.current?.contentWindow) }}
        />
      </div>
    </div>
  )
}
