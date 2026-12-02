// Every built-in connector's desktop-app link (`BuiltinConnector.appLink`, shared/core/builtin-connectors.ts) is the
// one non-web scheme main hands the OS (`isConnectorAppLink`, electron/external-url.ts). Guards, for each declaration
// (a new connector with `appLink` must add its sample here, or this fails): its scheme is never a web, mail, file or
// script scheme; the links its own `forMessage` makes pass; and no near variant of them — whitespace or a line break
// around it, a fragment, an extra parameter, a %-encoded character, the scheme in capitals — passes its `isAppLink` or
// the guard. ipc-app.test.ts checks the same guard through `shell:openExternal` for the Slack shapes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BUILTIN_CONNECTOR_IDS, BUILTIN_CONNECTORS, isConnectorAppLink, NOT_APP_SCHEMES, type BuiltinConnectorId, type ConnectorAppLink } from '../../shared/core/builtin-connectors'

type Sample = { message: Parameters<ConnectorAppLink['forMessage']>[0]; space: string }

/** Messages whose app link each declaring connector makes: every form it makes (a channel, a DM…). */
const SAMPLES: Partial<Record<BuiltinConnectorId, Sample[]>> = {
  slack: [
    { message: { sourceRef: 'slack:C0123ABCD:1730800000.123456', threadRef: null, from: 'slack:U0SENDER1' }, space: 'T0DIV123' },
    { message: { sourceRef: 'slack:D0123ABCD:1730800000.123456', threadRef: 'slack:D0123ABCD:1730800000.123456', from: 'slack:U0SENDER1' }, space: 'T0DIV123' },
  ],
}

function variants(link: string, scheme: string): string[] {
  // One id character (the last one) written %-encoded: the same link to a lenient parser, never to the guard.
  const last = link.at(-1) ?? ''
  const encoded = `${link.slice(0, -1)}%${last.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`
  return [
    ` ${link}`, `${link} `, `\t${link}`, `${link}\n`, `\n${link}`, `${link}\r`, `${link}\r\n`,
    `${link}#x`, `${link}&x=1`, encoded, `${scheme.toUpperCase()}${link.slice(scheme.length)}`,
  ]
}

test('every declared app link keeps to its exact shape: no web scheme, no near variant', () => {
  const declaring = BUILTIN_CONNECTOR_IDS.filter(id => (BUILTIN_CONNECTORS[id].appLink as ConnectorAppLink | null) !== null)
  assert.ok(declaring.length > 0)
  for (const id of declaring) {
    const appLink = BUILTIN_CONNECTORS[id].appLink as ConnectorAppLink
    assert.ok(!NOT_APP_SCHEMES.has(appLink.scheme), `${id}: ${appLink.scheme}`)
    assert.match(appLink.scheme, /^[a-z][a-z0-9+.-]*:$/, id)
    const samples = SAMPLES[id]
    assert.ok(samples && samples.length > 0, `${id} declares an app link: add its samples here`)
    for (const s of samples) {
      const link = appLink.forMessage(s.message, s.space)
      assert.ok(link !== null, `${id}: ${JSON.stringify(s)}`)
      assert.ok(appLink.isAppLink(link) && isConnectorAppLink(link), link)
      for (const v of variants(link, appLink.scheme)) {
        assert.equal(appLink.isAppLink(v), false, `${id} isAppLink: ${JSON.stringify(v)}`)
        assert.equal(isConnectorAppLink(v), false, `${id} guard: ${JSON.stringify(v)}`)
      }
    }
  }
})
