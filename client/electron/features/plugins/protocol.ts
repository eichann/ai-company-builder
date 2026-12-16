/**
 * `acb-plugin://<ref>/ui/…` (stage 4b, plan A5, `.claude/rules/plugin-frame.md`; P4,
 * `plugin-trust.md`): a business plugin's screen files, served only from the trusted copy the
 * gate made (`gate.ts`: kept for this company now, its bytes equal to its fingerprint, and — when
 * signatures are required — in the company's signed, fresh list). `<ref>` is the copy's 128-bit
 * random name; the disk is never read here. No Electron: the shell registers `serve` with
 * `protocol.handle` (`electron-adapter.ts`).
 *
 * - The address must be a `ui/` file of a ref (`parsePluginFrameUrl`): `%` escapes, `\`, `..`,
 *   `plugin.yaml` / `steps/` / `types/` → 404.
 * - The ref must still be valid now (`gate.resolve`: the same account, kept, before its `until`,
 *   still in the signed list) → else 404.
 *
 * Each answer carries the frame's CSP (`pluginFrameCsp`: no network at all), `nosniff`, `no-store`,
 * and `Access-Control-Allow-Origin: null` (the frame's origin is opaque — sandboxed without
 * `allow-same-origin` — and module scripts are fetched in CORS mode; the CSP still refuses every
 * `fetch`).
 */
import { parsePluginFrameUrl, pluginFrameCsp, pluginUiBase, type PluginPackageRef } from '../../../shared/plugin-bridge'
import type { PluginGate } from './gate'

export interface PluginFileServerDeps {
  gate: Pick<PluginGate, 'open' | 'resolve'>
}

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  woff: 'font/woff',
  woff2: 'font/woff2',
}

export function createPluginFileServer(deps: PluginFileServerDeps) {
  const notFound = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })

  return {
    async serve(request: { url: string; method?: string }): Promise<Response> {
      if (request.method && request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 })
      const address = parsePluginFrameUrl(request.url)
      if (!address) return notFound()
      const copy = deps.gate.resolve(address.frame)
      const bytes = copy?.files.get(address.path)
      if (!bytes) return notFound()
      const ext = address.path.slice(address.path.lastIndexOf('.') + 1).toLowerCase()
      return new Response(request.method === 'HEAD' ? null : new Uint8Array(bytes), {
        status: 200,
        headers: {
          'Content-Type': MIME[ext] ?? 'application/octet-stream',
          'Content-Security-Policy': pluginFrameCsp(pluginUiBase(address.frame)),
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'Access-Control-Allow-Origin': 'null',
        },
      })
    },
    /**
     * A package's declaration, its file list and the ref its frames are served under, from the
     * gate's trusted copy (screens.ts, A6): null when the gate refuses it.
     */
    async declaration(companyId: string, ref: PluginPackageRef): Promise<{ manifest: string; files: Set<string>; frame: string } | null> {
      const copy = await deps.gate.open(companyId, ref)
      const manifest = copy?.files.get('plugin.yaml')
      if (!copy || !manifest) return null
      return { manifest: new TextDecoder().decode(manifest), files: new Set(copy.files.keys()), frame: copy.ref }
    },
  }
}

export type PluginFileServer = ReturnType<typeof createPluginFileServer>
