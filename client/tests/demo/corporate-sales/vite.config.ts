// DEMO ONLY. Serves the corporate-sales screen demo (tests/corporate-sales-demo.html):
//
//   cd client && npx vite -c tests/demo/corporate-sales/vite.config.ts --port 4192 --host 127.0.0.1 --strictPort
//   → http://127.0.0.1:4192/tests/corporate-sales-demo.html   (?step=0..3 starts further into the story)
//
// The preview pages' renderer-only config (tests/ui/vite.config.ts) plus one middleware: the demo package's ui/
// files under /__plugin/corporate-sales/0.5.0/ui/ with the frame's real CSP (pluginFrameCsp, as acb-plugin://
// answers in the app), and ui/tokens.css made from the app's design tokens (a real package carries a copy).
import { defineConfig, mergeConfig, type Plugin } from 'vite'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import base from '../../ui/vite.config'
import { pluginFrameCsp } from '../../../shared/plugin-bridge'

const here = path.dirname(fileURLToPath(import.meta.url))
const UI = path.resolve(here, '../../fixtures/plugins/corporate-sales-demo/ui')
const TOKENS = path.resolve(here, '../../../../shared/design-tokens')
const BASE = '/__plugin/corporate-sales/0.5.0/ui/'
const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' }

function pluginFiles(): Plugin {
  return {
    name: 'demo-plugin-files',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`)
        if (url.pathname === '/__fixture/corporate-sales-demo/plugin.yaml') {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8')
          res.end(fs.readFileSync(path.join(UI, '..', 'plugin.yaml')))
          return
        }
        if (!url.pathname.startsWith('/__plugin/')) return next()
        const name = url.pathname.startsWith(BASE) ? url.pathname.slice(BASE.length) : ''
        let body: Buffer | string | null = null
        if (name === 'tokens.css') {
          body = ['primitives.css', 'theme.css'].map(f => fs.readFileSync(path.join(TOKENS, f), 'utf8')).join('\n')
        } else if (/^[a-z][a-z0-9-]*\.(html|js|css)$/.test(name) && fs.existsSync(path.join(UI, name))) {
          body = fs.readFileSync(path.join(UI, name))
        }
        if (body === null) { res.statusCode = 404; res.end(); return }
        res.setHeader('Content-Type', TYPES[name.split('.').pop()!])
        res.setHeader('Content-Security-Policy', pluginFrameCsp(`${url.origin}${BASE}`))
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Referrer-Policy', 'no-referrer')
        res.end(body)
      })
    },
  }
}

export default mergeConfig(base, defineConfig({ plugins: [pluginFiles()], server: { port: 4192, strictPort: true, host: '127.0.0.1' } }))
