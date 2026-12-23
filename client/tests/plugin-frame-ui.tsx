/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for a plugin's screen (plugin-frame.md): the real frame and bridge host, with the
// page served from this preview server under /__plugin/ (the spec answers it with the CSP
// `acb-plugin://` gives; Chromium here cannot load the custom scheme). The app's window holds a
// fake electronAPI and a stored value the frame must not reach; what reached "main" is listed.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/index.css'
import { PluginFrameView } from '../src/features/plugins/components/PluginFrame'
import { installElectronAPI } from './ui/fixtures/electron-api'

try { localStorage.setItem('acb-secret', 'app-only') } catch { /* storage may be off */ }

let report: (line: string) => void = () => {}
installElectronAPI({
  callPluginBridge: async (companyId, plugin, op, args, pressed) => {
    report(`main ${companyId} ${plugin.id}@${plugin.version} ${op} ${JSON.stringify(args)}${pressed === true ? ' pressed' : ''}`)
    if (op === 'approvals.approve') return { ok: false, error: { code: 'UNKNOWN_OP', message: 'unknown op' } }
    return { ok: true, data: { total: 0, records: [] } }
  },
  // A screen's ［外で開く］ as it reaches main (main asks the server and opens the browser; here it is only listed).
  openPluginOutside: async (companyId, plugin, recordId) => {
    report(`outside ${companyId} ${plugin.id}@${plugin.version} ${recordId}`)
    return { ok: true, data: null }
  },
})
// ?entry=<file>: another page of the package (the spec serves it).
const asked = new URLSearchParams(location.search).get('entry') ?? ''
const entry = /^[a-z]+\.html$/.test(asked) ? asked : 'index.html'
// ?app=3: a screen of that app part (its changes then need the person's press); else one written for app 0.9.0.
const uiApp = new URLSearchParams(location.search).get('app') === '3' ? 3 : 2

function Preview() {
  const [lines, setLines] = useState<string[]>([])
  report = line => setLines(l => [...l, line])
  return (
    <main className="min-h-screen bg-white p-8 text-gray-900">
      <PluginFrameView
        companyId="co-preview"
        plugin={{ id: 'planning', version: '0.1.0' }}
        uiApp={uiApp}
        entry={`ui/${entry}`}
        title="番組"
        src={`/__plugin/planning/0.1.0/ui/${entry}`}
        className="h-64 w-full border"
        onOpen={target => { report(`open ${JSON.stringify(target)}`); return { ok: true, data: null } }}
      />
      {/* A field of the app beside the screen (the consultation's composer stands for it). */}
      <input aria-label="相談の入力" className="mt-2 border" />
      <ul aria-label="本体が受け取ったもの">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
