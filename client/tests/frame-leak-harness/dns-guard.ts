// A prototype of the DNS guard for the member-screen room (design 「自分専用の画面」 stage 5-0), measured by
// tests/frame-leak-electron.test.ts. Measured on Electron 45: a `<link rel=dns-prefetch>` name is looked up by
// Chromium's resolver whatever the session's proxy (PAC, fixed http / socks5, direct), `X-DNS-Prefetch-Control: off`,
// the CSP or the WebRTC policy; Electron has no switch or per-session setting that stops it (Blink checks only its
// own `dnsPrefetchingEnabled` web preference, which Electron does not expose). So the guard keeps a link element
// from ever existing in the room's page:
//
// 1. the screen's HTML as delivered has no `<link` (nor a frame-making tag), and is UTF-8 (`screenHtmlAllowed`);
// 2. the CSP turns on Trusted Types with only a policy named `default` (`DNS_GUARD_CSP`): every string → HTML sink
//    (innerHTML, insertAdjacentHTML, DOMParser, createContextualFragment, setHTMLUnsafe, srcdoc, document.write…)
//    passes through that one policy, which the room's preload creates before the page's scripts run, and which
//    refuses markup naming those tags, with or without a namespace prefix — innerHTML keeps working otherwise;
// 3. the room's preload (`dnsGuardPreload`) refuses `createElement` / `createElementNS` / `createDocument` of those tags, takes the
//    link and frame constructors, XSLTProcessor and the sanitizer's `setHTML` away, and keeps DOMParser to HTML
//    (an XML parse can name an XHTML link with a prefix and character references the policy cannot see).
//
// Frames are refused because a frame's empty document is another realm with the untouched DOM (and no preload).

/** The tags whose element must never exist in the room's page. Lower-case ASCII. */
export const DNS_GUARD_TAGS: readonly string[] = ['link', 'iframe', 'frame', 'frameset', 'object', 'embed', 'fencedframe', 'portal']

/** Added to the room's CSP. */
export const DNS_GUARD_CSP = "require-trusted-types-for 'script'; trusted-types default"

const lowerAscii = (s: string) => s.replace(/[A-Z]/g, c => c.toLowerCase())

/**
 * Whether the screen's HTML may be served: valid UTF-8 (served as `charset=utf-8`; a UTF-16 byte-order mark would
 * win over the header and is not valid UTF-8), with no `<` followed by one of the tags (ASCII case-insensitive, as
 * the HTML tokenizer reads a tag name; a character reference cannot make a tag name). Anywhere in the text —
 * comments and scripts too: refusing more than the parser would make is the safe side.
 */
export function screenHtmlAllowed(bytes: Uint8Array): boolean {
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return false }
  const lower = lowerAscii(text)
  return !DNS_GUARD_TAGS.some(tag => lower.includes(`<${tag}`))
}

/**
 * Runs in the page's main world before its scripts (`contextBridge.executeInMainWorld({ func, args: [tags] })`).
 * A string, not a function: a compiled function's source may call helpers the page does not have. It uses only
 * what it captured first (the page can replace `RegExp.prototype.exec`, `String.prototype.*`, `Array` iterators
 * later, so the checks use none of them).
 */
export const DNS_GUARD_MAIN_WORLD = String.raw`(tags) => {
  const apply = Reflect.apply
  const charCodeAt = String.prototype.charCodeAt
  const TE = TypeError
  const refuse = () => { throw new TE('ACB: this element cannot be used in a screen') }
  const lowerAt = (s, i) => { const c = apply(charCodeAt, s, [i]); return c >= 65 && c <= 90 ? c + 32 : c }
  const sameAt = (s, at, word) => {
    if (at + word.length > s.length) return false
    for (let k = 0; k < word.length; k++) if (lowerAt(s, at + k) !== apply(charCodeAt, word, [k])) return false
    return true
  }
  const list = []
  for (let j = 0; j < tags.length; j++) list[j] = '' + tags[j]
  // A tag's name in markup: after '<', up to whitespace, '/' or '>'; its part after the last ':' (an XML parse —
  // a fragment parsed into an XML document, \`new Document()\` — makes \`<h:link xmlns:h="…xhtml">\` a link).
  const markupForbidden = s => {
    for (let i = 0; i < s.length; i++) {
      if (apply(charCodeAt, s, [i]) !== 60) continue
      let end = i + 1
      let start = end
      for (; end < s.length; end++) {
        const c = apply(charCodeAt, s, [end])
        if (c === 32 || c === 9 || c === 10 || c === 12 || c === 13 || c === 47 || c === 62) break
        if (c === 58) start = end + 1
      }
      for (let j = 0; j < list.length; j++) {
        if (sameAt(s, i + 1, list[j])) return true
        if (list[j].length === end - start && sameAt(s, start, list[j])) return true
      }
    }
    return false
  }
  // A qualified name: the part after the last ':' is the local name.
  const nameForbidden = n => {
    let start = 0
    for (let i = 0; i < n.length; i++) if (apply(charCodeAt, n, [i]) === 58) start = i + 1
    for (let j = 0; j < list.length; j++) if (list[j].length === n.length - start && sameAt(n, start, list[j])) return true
    return false
  }
  const D = Document.prototype
  const createElement = D.createElement
  const createElementNS = D.createElementNS
  // Each name is turned into a string once, and that string is what the DOM gets (no second toString).
  D.createElement = function createElement_(name, options) { const n = '' + name; if (nameForbidden(n)) refuse(); return apply(createElement, this, [n, options]) }
  D.createElementNS = function createElementNS_(ns, name, options) { const n = '' + name; if (nameForbidden(n)) refuse(); return apply(createElementNS, this, [ns, n, options]) }
  const parse = DOMParser.prototype.parseFromString
  DOMParser.prototype.parseFromString = function parseFromString_(s, type) { const t = '' + type; if (t !== 'text/html') refuse(); return apply(parse, this, [s, t]) }
  for (const k of ['HTMLLinkElement', 'HTMLIFrameElement', 'HTMLFrameElement', 'HTMLFrameSetElement', 'HTMLObjectElement', 'HTMLEmbedElement', 'HTMLFencedFrameElement', 'HTMLPortalElement', 'XSLTProcessor']) delete globalThis[k]
  delete Element.prototype.setHTML
  if (typeof ShadowRoot !== 'undefined') delete ShadowRoot.prototype.setHTML
  delete Document.parseHTML
  // An XML document's root element is made without createElementNS.
  const createDocument = DOMImplementation.prototype.createDocument
  DOMImplementation.prototype.createDocument = function createDocument_(ns, name, doctype) { const n = name === null ? '' : '' + name; if (nameForbidden(n)) refuse(); return apply(createDocument, this, [ns, n, doctype]) }
  // Last: should it throw, the DOM above is guarded anyway, and Trusted Types without a policy refuses every string.
  trustedTypes.createPolicy('default', {
    createHTML: s => { if (typeof s !== 'string' || markupForbidden(s)) refuse(); return s },
    createScript: () => refuse(),
    createScriptURL: s => s,
  })
}`

/** The room's preload file: the WebRTC constructors taken away (stage 0) and the guard above. */
export function dnsGuardPreload(): string {
  return `const { contextBridge } = require('electron')
contextBridge.executeInMainWorld({ func: () => { for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCIceTransport']) delete globalThis[k] } })
contextBridge.executeInMainWorld({ func: ${DNS_GUARD_MAIN_WORLD}, args: [${JSON.stringify(DNS_GUARD_TAGS)}] })
`
}
