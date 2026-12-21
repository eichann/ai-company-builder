// DEMO ONLY: the demo's look at the outside systems beside the plugin's screen, so one sees a cell change there after it was
// changed in ACB. What it draws is the sample's own page (its demo folder, named by the world file's `look`); here it gets
// its place, its label, and what each system holds now.
import { useEffect, useMemo, useRef } from 'react'
import { DialogCloseButton } from '../../src/shared/ui/Dialog'
import type { OutsideHeld } from '../../../plugin-kit/src/demo/assumed-ops'

export function OutsideLook({ html, look, onClose }: { html: string; look: { recordId: string; systems: OutsideHeld[] }; onClose: () => void }) {
  const src = useMemo(() => URL.createObjectURL(new Blob([html], { type: 'text/html' })), [html])
  const frame = useRef<HTMLIFrameElement>(null)
  const say = () => frame.current?.contentWindow?.postMessage({ type: 'acb-demo-look', ...look }, '*')
  useEffect(say)
  return (
    <aside className="demo-out" aria-label="デモ：外のサービスでの見え方">
      <header><div><h2>デモ：外のサービスでの見え方</h2><p>色の付いた所が、ACB から書いた所です。作りもので、本物の画面ではありません。</p></div><DialogCloseButton onClick={onClose} /></header>
      <iframe ref={frame} src={src} sandbox="allow-scripts" title="外のサービスでの見え方（デモ）" onLoad={say} />
    </aside>
  )
}
