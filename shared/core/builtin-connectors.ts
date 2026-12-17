/**
 * The core connectors built into ACB (基幹のつなぎ先, stage 3 A1,
 * `.claude/rules/connector-roles.md` "Built-in connectors"): connectors whose
 * code ships with the app (they need code, not only a declaration), yet are
 * put in and taken out like a plugin — shown in the admin console's
 * 「つないでいるサービス」, switched on and off by the company's admin, stopped
 * for every company by the operator's stop file (`<PLUGINS_DIR>/stopped`
 * naming the id). They are not packages in `PLUGINS_DIR`.
 *
 * Each declares the core roles it serves (`shared/core/connector-roles.ts`)
 * and its own optional capabilities: things only this service has (Google
 * Drive), which a business plugin may use by name but the core app never asks
 * for. Google stays where its code is (plan §5-2); this is its declaration.
 * Slack (A3) serves the chat role; its code is services/slack-*.ts.
 *
 * Pure: imports only shared/core.
 */
import type { RoleServing } from './connector-roles'
import { isDriveId } from './google-drive'
import { isSlackAppLink, SLACK_POINTER_PREFIX, slackAppLink } from './slack'

export interface BuiltinConnector {
  /** The connector's id: the role resolver's connector id and the operator stop file's name. */
  id: string
  /** The service's name as people know it (shown as is). */
  label: string
  /** One sentence for the admin's list: what it lets ACB do. */
  summary: string
  /** The core roles it serves, with their operations and optional role capabilities. */
  servings: readonly RoleServing[]
  /** Its own capabilities beyond the roles (not roles: the core app never asks for them). */
  capabilities: readonly { id: string; label: string }[]
  /**
   * Places outside ACB where a scheduled job's deliverables may go (`jobs.md` "A deliverable place outside";
   * owner decision 2026-11-11: a job names `{ connector, kind, ref }`, never one service's own field). Each
   * kind: its words, who chooses the exact place (`responsible`: the job's responsible person, when accepting —
   * the only way under a per-member permission such as Drive's `drive.file`), and the connector's AI routes
   * (`<METHOD> <path under /api/records-ai>`) and app tools a run of such a job may use for it — nothing else
   * of the connector. The connector's own route checks the run puts only into the chosen place.
   */
  deliveryPlaces: readonly DeliveryPlaceKind[]
  /**
   * Opening a message it brought in (a 来た連絡's `source_ref`) in the service's own desktop app instead of the
   * browser (owner FB 2026-12-02); null when it has none. The core never names the service: it asks this.
   */
  appLink: ConnectorAppLink | null
}

/**
 * A connector's desktop-app links (`BuiltinConnector.appLink`). Its links are the only ones of a scheme other than
 * http(s) / mailto the app hands the OS (`isConnectorAppLink`, client/electron/external-url.ts), and only in the
 * exact shape `isAppLink` accepts; the web link stays the fallback (no app on this computer, no workspace id).
 */
export interface ConnectorAppLink {
  /** The scheme its desktop app registers, as `URL.protocol` (with the colon). Never a web, file or script scheme. */
  scheme: string
  /** The prefix of the message pointers (`source_ref`) that are its own. */
  pointerPrefix: string
  /** Where the member's workspace id is read: `GET /api/companies/:id<path>`, the answer's `data[field]` (absent → the web link). */
  space: { path: string; field: string }
  /** The app's link to a message (its `source_ref`, `thread_ref` and `from_address`) in workspace `space`; null → the web link. */
  forMessage(message: { sourceRef: string; threadRef: string | null; from: string | null }, space: string): string | null
  /** Exactly the links `forMessage` makes (fixed shape, id characters only). */
  isAppLink(url: string): boolean
}

/** A kind of place a connector offers for a scheduled job's deliverables (`BuiltinConnector.deliveryPlaces`). */
export interface DeliveryPlaceKind {
  kind: string
  label: string
  chosenBy: 'responsible'
  routes: readonly string[]
  tools: readonly string[]
  /** One sentence for the run's first message: how to put a file there (`{ref}`: the chosen place's id). */
  howToPut: string
  /**
   * One sentence for the first message of a run after 「もう一度」, said after the files earlier runs of the occurrence
   * already put there (`JobMadeBefore.file`): that the run may update that same file instead of making a new one.
   */
  howToUpdateMadeBefore: string
  /** Whether a value is one of this place's file ids (what the run names to update a file; Drive: `isDriveId`). */
  isFileId: (v: unknown) => boolean
  /** For the screens: how long a chosen place lasts and what ends it (the connector's own rule). */
  lapseNote: string
}

export const BUILTIN_CONNECTORS = {
  google: {
    id: 'google',
    label: 'Google Workspace',
    summary: 'メンバーが自分で許可すると、予定・メール・Meet の議事録を ACB が読み、本人が確かめたメールを送れます。',
    servings: [
      { role: 'calendar', operations: ['read', 'write'], capabilities: [] },
      { role: 'mail', operations: ['read', 'send'], capabilities: ['sent_samples'] },
      { role: 'meetings', operations: ['read'], capabilities: ['transcript', 'attendees'] },
    ],
    capabilities: [{ id: 'drive', label: 'Drive で選んだものを読む・置く' }],
    deliveryPlaces: [{
      kind: 'drive_folder', label: 'Google Drive のフォルダ', chosenBy: 'responsible',
      // The status (its own folder and the files its puts made there), the put, and a put's receipt; never a read or a pick.
      routes: ['GET /google/drive/status', 'POST /google/drive/put', 'GET /google/drive/puts/:putId'],
      tools: ['drive_picked', 'drive_put'],
      lapseNote: '選んだフォルダは、置くたびに90日延びます。90日のあいだ何も置かれないと、選び直しが要ります（Google Drive のフォルダを ACB が使える期間）。',
      howToPut: 'できたものは、保存したファイルを drive_put で Google Drive のフォルダ（folderId: {ref}）に置きます（Markdown / HTML は as: "google_doc" で Google ドキュメントにする）。置けるのはこのフォルダだけです。前の回に作ったファイルを直すときは drive_picked で確かめ、その fileId を updateFileId に渡して上書きします（省くと新しいファイルが増えます）。置いたファイルはやることに自動でつながります。リンクは job_report の summary にも書いてください。',
      howToUpdateMadeBefore: '上の Google Drive のファイル（fileId つき）は、前回この仕事がこのフォルダに置いたものです。手順書が「更新する」「前のものを直す」などと言うときは、新しいファイルを作らずに、drive_put の updateFileId にその fileId を渡して同じファイルを上書きしてください（drive_picked にも出ています）。上書きが断られたとき（Drive で人が変えていた、など）は上書きせず、新しいファイルとして置いて、そのことを job_report の summary に書いてください。',
      isFileId: isDriveId,
    }],
    appLink: null,
  },
  slack: {
    id: 'slack',
    label: 'Slack',
    summary: 'メンバーが自分で許可すると、自分あての DM とメンションを ACB が受け取り、本人が確かめた返事を送れます。大事な知らせを会社のボットが DM で届けます。',
    servings: [
      { role: 'chat', operations: ['receive', 'reply'], capabilities: ['sent_samples'] },
    ],
    capabilities: [],
    deliveryPlaces: [],
    // Documented deep links only (docs.slack.dev "Deep linking into Slack"): a DM as the sender's DM, else the channel; never one message.
    appLink: { scheme: 'slack:', pointerPrefix: SLACK_POINTER_PREFIX, space: { path: '/me/slack', field: 'teamId' }, forMessage: slackAppLink, isAppLink: isSlackAppLink },
  },
} as const satisfies Record<string, BuiltinConnector>

export type BuiltinConnectorId = keyof typeof BUILTIN_CONNECTORS

export const BUILTIN_CONNECTOR_IDS = Object.keys(BUILTIN_CONNECTORS) as BuiltinConnectorId[]

export const isBuiltinConnectorId = (v: unknown): v is BuiltinConnectorId =>
  typeof v === 'string' && Object.prototype.hasOwnProperty.call(BUILTIN_CONNECTORS, v)

/**
 * Schemes no connector may declare for its app: the web, mail, files and scripts are never an app link. Exported
 * read-only for the declaration test (`client/tests/connector-app-links.test.ts`: no declared scheme is one of them).
 */
export const NOT_APP_SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:', 'file:', 'javascript:', 'data:', 'blob:', 'about:'])

/** The connector whose message pointer this is, when it opens messages in its own app. */
export function appLinkConnectorOf(sourceRef: unknown): { id: BuiltinConnectorId; appLink: ConnectorAppLink } | null {
  if (typeof sourceRef !== 'string') return null
  for (const id of BUILTIN_CONNECTOR_IDS) {
    const appLink: ConnectorAppLink | null = BUILTIN_CONNECTORS[id].appLink
    if (appLink && sourceRef.startsWith(appLink.pointerPrefix)) return { id, appLink }
  }
  return null
}

/** The app link for a message (a 来た連絡's fields), given the member's workspace ids by connector (`spaces`); null → the web link. */
export function connectorAppLinkFor(fields: { source_ref?: unknown; thread_ref?: unknown; from_address?: unknown }, spaces: Readonly<Record<string, string>>): string | null {
  const c = appLinkConnectorOf(fields.source_ref)
  const space = c ? spaces[c.id] : undefined
  if (!c || typeof space !== 'string') return null
  const text = (v: unknown) => (typeof v === 'string' ? v : null)
  const link = c.appLink.forMessage({ sourceRef: fields.source_ref as string, threadRef: text(fields.thread_ref), from: text(fields.from_address) }, space)
  return link !== null && isConnectorAppLink(link) ? link : null
}

/** Whether a URL is a desktop-app link a built-in connector declares, in exactly its shape. */
export function isConnectorAppLink(url: unknown): url is string {
  if (typeof url !== 'string') return false
  let protocol: string
  try { protocol = new URL(url).protocol } catch { return false }
  if (NOT_APP_SCHEMES.has(protocol)) return false
  return BUILTIN_CONNECTOR_IDS.some(id => {
    const appLink: ConnectorAppLink | null = BUILTIN_CONNECTORS[id].appLink
    return !!appLink && appLink.scheme === protocol && appLink.isAppLink(url)
  })
}
