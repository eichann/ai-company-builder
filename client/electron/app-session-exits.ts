/**
 * What the app's own session may reach on the network (plugin-frame.md "What leaves the computer"). A business
 * plugin's screen is an iframe of the app's page, so it shares the app's session; its CSP holds every request, but
 * not WebRTC (STUN, ICE checks, TURN over UDP and TCP) or a `<link rel=dns-prefetch>` — measured (2026-12-04,
 * Electron 45, `tests/frame-leak-electron.test.ts`): ICE checks carrying the page's own bytes reached a LAN address,
 * TURN over TCP reached a host by name, and a dns-prefetch name reached the resolver (that one is closed app-wide by the
 * Blink settings, `electron-adapter.ts` `applyBlinkSettings`; a proxy acts only after a lookup). So the app's session sends
 * every connection to the shell's refusing proxy except the web hosts the app's own page loads from (its CSP:
 * `client/index.html`), and every page on it uses WebRTC `disable_non_proxied_udp` (no UDP; its TCP goes to that
 * proxy). Loopback is never proxied by Chromium (the app's dev server and chat server stay direct).
 * No Electron here: the shell (`electron-adapter.ts` `closeAppSessionExits`) applies it.
 */

/** The web hosts the app's own page loads from: the https hosts of `client/index.html`'s CSP (a test keeps them equal). */
export const APP_SESSION_WEB_HOSTS: readonly string[] = ['image.docbase.io']

/**
 * The PAC script of the app's session: https to the app's web hosts on the default port direct (a TURN server named
 * by a page on such a host with another port is not), every other connection to the refusing proxy. Kept to a fixed
 * string with no branch that can throw: Chromium goes DIRECT when a PAC script fails, and Electron has no
 * "mandatory PAC".
 */
export function appSessionProxyScript(refusePort: number): string {
  if (!Number.isInteger(refusePort) || refusePort <= 0 || refusePort > 65535) throw new Error('bad refusing proxy port')
  const direct = JSON.stringify(APP_SESSION_WEB_HOSTS.map(host => `https://${host}/`))
  return `function FindProxyForURL(url, host) { var u = String(url).toLowerCase(); for (var i = 0; i < ${direct}.length; i++) { if (u.indexOf(${direct}[i]) === 0) return 'DIRECT'; } return 'PROXY 127.0.0.1:${refusePort}'; }`
}
