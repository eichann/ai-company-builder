/**
 * SQLite storage of a company's connector plugins (ports/plugins.ts): its
 * installs, mapping versions and history, bound to one company — built only
 * by the company handle (adapters/sqlite/company-data.ts), every statement
 * limited to `companyId`. The triggers of db/index.ts (migratePluginTables)
 * refuse a mapping under another company's install and a key of another
 * company.
 */
import type Database from 'better-sqlite3'
import { UNSETTLED_WRITE_STATES } from '../../../shared/core/send-outcome'
import type { ExternalLinkRow, PluginPolicyAckRow, PluginHistoryRow, PluginInstallRow, PluginMappingRow, PluginOperationRow, PluginRepository } from '../../ports/plugins'

const OP_COLUMNS = `id, plugin_id, operation, plugin_version, fingerprint, mapping_version, connection_id, account_id, object, external_id, record_id,
  actor_id, actor_kind, actor_source, conversation_id, state, fields, written, previous, reason, undo_of, undone_by, record_version, created_at, updated_at,
  replaced_by, approved_by, run_id, approval_id`
type OpRow = {
  id: string; plugin_id: string; operation: string; plugin_version: string; fingerprint: string; mapping_version: number; connection_id: string
  account_id: string; object: string; external_id: string | null; record_id: string | null; actor_id: string; actor_kind: 'human' | 'ai'; actor_source: string | null
  conversation_id: string | null; state: PluginOperationRow['state']; fields: string; written: string; previous: string; reason: string | null
  undo_of: string | null; undone_by: string | null; record_version: number | null; created_at: string; updated_at: string
  replaced_by: string | null; approved_by: string | null; run_id: string | null; approval_id: string | null
}
const toOp = (r: OpRow): PluginOperationRow => ({
  id: r.id, pluginId: r.plugin_id, operation: r.operation, pluginVersion: r.plugin_version, fingerprint: r.fingerprint, mappingVersion: r.mapping_version,
  connectionId: r.connection_id, accountId: r.account_id, object: r.object, externalId: r.external_id, recordId: r.record_id, actorId: r.actor_id,
  actorKind: r.actor_kind, actorSource: r.actor_source, conversationId: r.conversation_id, state: r.state, fields: r.fields, written: r.written,
  previous: r.previous, reason: r.reason, undoOf: r.undo_of, undoneBy: r.undone_by, recordVersion: r.record_version, createdAt: r.created_at, updatedAt: r.updated_at,
  replacedBy: r.replaced_by, approvedBy: r.approved_by, runId: r.run_id, approvalId: r.approval_id,
})

type LinkRow = {
  plugin_id: string; connection_id: string; account_id: string; object: string; external_id: string; record_id: string
  external_updated_at: string | null; seen_at: string
}
const toLink = (r: LinkRow): ExternalLinkRow => ({
  pluginId: r.plugin_id, connectionId: r.connection_id, accountId: r.account_id, object: r.object, externalId: r.external_id,
  recordId: r.record_id, externalUpdatedAt: r.external_updated_at, seenAt: r.seen_at,
})
const LINK_COLUMNS = 'plugin_id, connection_id, account_id, object, external_id, record_id, external_updated_at, seen_at'

type InstallRow = {
  plugin_id: string; version: string; fingerprint: string; service: string; connection_id: string; account_id: string | null
  enabled: number; managed_since: string | null; key_id: string | null
  mapping_version: number; updated_at: string; updated_by: string
}
const toInstall = (r: InstallRow): PluginInstallRow => ({
  pluginId: r.plugin_id, version: r.version, fingerprint: r.fingerprint, service: r.service, connectionId: r.connection_id,
  accountId: r.account_id, enabled: r.enabled === 1, managedSince: r.managed_since, keyId: r.key_id,
  mappingVersion: r.mapping_version, updatedAt: r.updated_at, updatedBy: r.updated_by,
})
const INSTALL_COLUMNS = 'plugin_id, version, fingerprint, service, connection_id, account_id, enabled, managed_since, key_id, mapping_version, updated_at, updated_by'
type HistoryRow = { id: string; plugin_id: string; action: string; at: string; by_user: string; change: string }
const toHistory = (r: HistoryRow): PluginHistoryRow => ({ id: r.id, pluginId: r.plugin_id, action: r.action, at: r.at, by: r.by_user, change: r.change })

/** The states of an update that is not settled yet (it may hold up the next write to its object). */
const UNSETTLED = UNSETTLED_WRITE_STATES.map(s => `'${s}'`).join(', ')

export function sqlitePluginRepository(conn: Database.Database, companyId: string): PluginRepository {
  const addHistory = (h: PluginHistoryRow) => conn.prepare(
    'INSERT INTO plugin_history (id, company_id, plugin_id, action, at, by_user, change) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(h.id, companyId, h.pluginId, h.action, h.at, h.by, h.change)
  /** `plugin_operations.open_on`: the outside object an update is open on. */
  const openOn = (connectionId: string, object: string, externalId: string) => `${connectionId}|${object}|${externalId}`
  const insertOp = (o: PluginOperationRow, open: string | null): boolean => conn.prepare(`INSERT INTO plugin_operations (company_id, ${OP_COLUMNS}, open_on)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(company_id, open_on) WHERE open_on IS NOT NULL DO NOTHING`)
    .run(companyId, o.id, o.pluginId, o.operation, o.pluginVersion, o.fingerprint, o.mappingVersion, o.connectionId, o.accountId, o.object, o.externalId,
      o.recordId, o.actorId, o.actorKind, o.actorSource, o.conversationId, o.state, o.fields, o.written, o.previous, o.reason, o.undoOf, o.undoneBy,
      o.recordVersion, o.createdAt, o.updatedAt, o.replacedBy, o.approvedBy, o.runId ?? null, o.approvalId ?? null, open).changes === 1

  return {
    install(pluginId) {
      const r = conn.prepare(`SELECT ${INSTALL_COLUMNS} FROM plugin_installs WHERE company_id = ? AND plugin_id = ?`).get(companyId, pluginId) as InstallRow | undefined
      return r ? toInstall(r) : null
    },
    installs() {
      return (conn.prepare(`SELECT ${INSTALL_COLUMNS} FROM plugin_installs WHERE company_id = ? ORDER BY plugin_id`).all(companyId) as InstallRow[]).map(toInstall)
    },
    addInstall(row, history) {
      return conn.transaction(() => {
        const added = conn.prepare(`
          INSERT INTO plugin_installs (company_id, plugin_id, version, fingerprint, service, connection_id, account_id, enabled, managed_since,
            key_id, mapping_version, updated_at, updated_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(company_id, plugin_id) DO NOTHING
        `).run(companyId, row.pluginId, row.version, row.fingerprint, row.service, row.connectionId, row.accountId, row.enabled ? 1 : 0,
          row.managedSince, row.keyId, row.mappingVersion, row.updatedAt, row.updatedBy).changes === 1
        if (added) addHistory(history)
        return added
      })()
    },
    changeInstall(pluginId, seen, change, at, by, history) {
      return conn.transaction(() => {
        const sets: string[] = []
        const values: Array<string | number | null> = []
        if (change.version !== undefined) { sets.push('version = ?'); values.push(change.version) }
        if (change.fingerprint !== undefined) { sets.push('fingerprint = ?'); values.push(change.fingerprint) }
        if (change.keyId !== undefined) { sets.push('key_id = ?'); values.push(change.keyId) }
        if (change.enabled !== undefined) { sets.push('enabled = ?'); values.push(change.enabled ? 1 : 0) }
        if (change.managed) { sets.push('managed_since = COALESCE(managed_since, ?)'); values.push(at) }
        // Only the columns named above change; the account, connection and mapping version stay the row's.
        // `key_id IS ?` also matches a null key.
        const changed = conn.prepare(`
          UPDATE plugin_installs SET ${[...sets, 'updated_at = ?', 'updated_by = ?'].join(', ')}
          WHERE company_id = ? AND plugin_id = ? AND version = ? AND fingerprint = ? AND key_id IS ? AND enabled = ? AND connection_id = ?
        `).run(...values, at, by, companyId, pluginId, seen.version, seen.fingerprint, seen.keyId, seen.enabled ? 1 : 0, seen.connectionId).changes === 1
        if (changed) addHistory(history)
        return changed
      })()
    },
    turnOff(pluginId, at, by, history) {
      return conn.transaction(() => {
        const changed = conn.prepare('UPDATE plugin_installs SET enabled = 0, updated_at = ?, updated_by = ? WHERE company_id = ? AND plugin_id = ? AND enabled = 1')
          .run(at, by, companyId, pluginId).changes === 1
        if (changed) addHistory(history)
        return changed
      })()
    },
    mapping(pluginId, version) {
      const r = conn.prepare('SELECT plugin_id, version, text, created_at, created_by FROM plugin_mappings WHERE company_id = ? AND plugin_id = ? AND version = ?')
        .get(companyId, pluginId, version) as { plugin_id: string; version: number; text: string; created_at: string; created_by: string } | undefined
      return r ? { pluginId: r.plugin_id, version: r.version, text: r.text, createdAt: r.created_at, createdBy: r.created_by } : null
    },
    mappingVersions(pluginId) {
      return (conn.prepare('SELECT plugin_id, version, created_at, created_by FROM plugin_mappings WHERE company_id = ? AND plugin_id = ? ORDER BY version DESC')
        .all(companyId, pluginId) as Array<{ plugin_id: string; version: number; created_at: string; created_by: string }>)
        .map(r => ({ pluginId: r.plugin_id, version: r.version, createdAt: r.created_at, createdBy: r.created_by }))
    },
    addMapping(row: PluginMappingRow, history) {
      conn.transaction(() => {
        conn.prepare('INSERT INTO plugin_mappings (company_id, plugin_id, version, text, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)')
          .run(companyId, row.pluginId, row.version, row.text, row.createdAt, row.createdBy)
        const changed = conn.prepare('UPDATE plugin_installs SET mapping_version = ?, updated_at = ?, updated_by = ? WHERE company_id = ? AND plugin_id = ?')
          .run(row.version, row.createdAt, row.createdBy, companyId, row.pluginId).changes
        if (changed !== 1) throw new Error('plugin mapping without its install')
        addHistory(history)
      })()
    },
    addHistory(h) { addHistory(h) },
    bindAccount(pluginId, connectionId, accountId, history) {
      return conn.transaction(() => {
        const changed = conn.prepare('UPDATE plugin_installs SET account_id = ? WHERE company_id = ? AND plugin_id = ? AND connection_id = ? AND account_id IS NULL')
          .run(accountId, companyId, pluginId, connectionId).changes
        if (changed === 1) addHistory(history)
        return changed === 1
      })()
    },
    renewConnection(pluginId, connectionId, at, by, history) {
      conn.transaction(() => {
        const old = conn.prepare('SELECT connection_id FROM plugin_installs WHERE company_id = ? AND plugin_id = ?').get(companyId, pluginId) as { connection_id: string } | undefined
        conn.prepare('UPDATE plugin_installs SET connection_id = ?, account_id = NULL, updated_at = ?, updated_by = ? WHERE company_id = ? AND plugin_id = ?')
          .run(connectionId, at, by, companyId, pluginId)
        if (old) {
          conn.prepare(`
            INSERT OR IGNORE INTO plugin_read_scopes (company_id, plugin_id, connection_id, subject_type, subject_id, added_by, added_at)
            SELECT company_id, plugin_id, ?, subject_type, subject_id, ?, ? FROM plugin_read_scopes WHERE company_id = ? AND plugin_id = ? AND connection_id = ?
          `).run(connectionId, by, at, companyId, pluginId, old.connection_id)
        }
        addHistory(history)
      })()
    },
    link(connectionId, accountId, object, externalId) {
      const r = conn.prepare(`SELECT ${LINK_COLUMNS} FROM plugin_external_links WHERE company_id = ? AND connection_id = ? AND account_id = ? AND object = ? AND external_id = ?`)
        .get(companyId, connectionId, accountId, object, externalId) as LinkRow | undefined
      return r ? toLink(r) : null
    },
    linkOfRecord(recordId) {
      const r = conn.prepare(`SELECT ${LINK_COLUMNS} FROM plugin_external_links WHERE company_id = ? AND record_id = ?`).get(companyId, recordId) as LinkRow | undefined
      return r ? toLink(r) : null
    },
    oldConnectionRecordIds() {
      // A link names the business plugin; its connection is the connector install's (plugins.md "Two roles"),
      // so "current" = the connection of any install of the company (connection ids are never reused).
      return (conn.prepare(`
        SELECT DISTINCT l.record_id FROM plugin_external_links l WHERE l.company_id = ? AND NOT EXISTS (
          SELECT 1 FROM plugin_external_links c JOIN plugin_installs i ON i.company_id = c.company_id AND i.connection_id = c.connection_id
          WHERE c.company_id = ? AND c.record_id = l.record_id)
      `).all(companyId, companyId) as Array<{ record_id: string }>).map(r => r.record_id)
    },
    linkedRecordIds(pluginId) {
      return (conn.prepare('SELECT record_id FROM plugin_external_links WHERE company_id = ? AND plugin_id = ? ORDER BY record_id').all(companyId, pluginId) as Array<{ record_id: string }>)
        .map(r => r.record_id)
    },
    audience(pluginId) {
      const r = conn.prepare('SELECT audience_id, revision, record_types FROM plugin_audiences WHERE company_id = ? AND plugin_id = ?').get(companyId, pluginId) as { audience_id: string; revision: number; record_types: string } | undefined
      return r ? { audienceId: r.audience_id, revision: r.revision, types: JSON.parse(r.record_types) as string[] } : null
    },
    audienceTypeOwner(type) {
      const r = conn.prepare('SELECT a.plugin_id FROM plugin_audiences a, json_each(a.record_types) t WHERE a.company_id = ? AND t.value = ? ORDER BY a.plugin_id LIMIT 1').get(companyId, type) as { plugin_id: string } | undefined
      return r?.plugin_id ?? null
    },
    saveAudience(pluginId, row, at, by) {
      conn.prepare(`INSERT INTO plugin_audiences (company_id, plugin_id, audience_id, revision, record_types, set_at, set_by) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(company_id, plugin_id) DO UPDATE SET audience_id = excluded.audience_id, revision = excluded.revision, record_types = excluded.record_types, set_at = excluded.set_at, set_by = excluded.set_by`)
        .run(companyId, pluginId, row.audienceId, row.revision, JSON.stringify(row.types), at, by)
    },
    users(pluginId) {
      const r = conn.prepare('SELECT subjects, revision FROM plugin_users WHERE company_id = ? AND plugin_id = ?').get(companyId, pluginId) as { subjects: string | null; revision: number } | undefined
      return r ? { subjects: r.subjects === null ? null : JSON.parse(r.subjects), revision: r.revision } : null
    },
    saveUsers(pluginId, row, at, by) {
      conn.prepare(`INSERT INTO plugin_users (company_id, plugin_id, subjects, revision, set_at, set_by) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(company_id, plugin_id) DO UPDATE SET subjects = excluded.subjects, revision = excluded.revision, set_at = excluded.set_at, set_by = excluded.set_by`)
        .run(companyId, pluginId, row.subjects === null ? null : JSON.stringify(row.subjects), row.revision, at, by)
    },
    saveLink(l) {
      conn.prepare(`
        INSERT INTO plugin_external_links (company_id, plugin_id, connection_id, account_id, object, external_id, record_id, external_updated_at, seen_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(company_id, connection_id, account_id, object, external_id) DO UPDATE SET external_updated_at = excluded.external_updated_at, seen_at = excluded.seen_at
      `).run(companyId, l.pluginId, l.connectionId, l.accountId, l.object, l.externalId, l.recordId, l.externalUpdatedAt, l.seenAt)
    },
    hasLinks(pluginId, connectionId, accountId) {
      return conn.prepare('SELECT 1 FROM plugin_external_links WHERE company_id = ? AND connection_id = ? AND account_id = ? AND plugin_id = ? LIMIT 1')
        .get(companyId, connectionId, accountId, pluginId) !== undefined
    },
    readMarks(pluginId, connectionId, accountId) {
      return (conn.prepare('SELECT object, through, read_at, left_out FROM plugin_read_marks WHERE company_id = ? AND plugin_id = ? AND connection_id = ? AND account_id = ?')
        .all(companyId, pluginId, connectionId, accountId) as Array<{ object: string; through: string | null; read_at: string; left_out: string }>)
        .map(r => ({ pluginId, connectionId, accountId, object: r.object, through: r.through, readAt: r.read_at, leftOut: JSON.parse(r.left_out) as string[] }))
    },
    saveReadMark(m) {
      conn.prepare(`
        INSERT INTO plugin_read_marks (company_id, plugin_id, connection_id, account_id, object, through, read_at, left_out) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(company_id, plugin_id, connection_id, account_id, object) DO UPDATE SET through = excluded.through, read_at = excluded.read_at, left_out = excluded.left_out
      `).run(companyId, m.pluginId, m.connectionId, m.accountId, m.object, m.through, m.readAt, JSON.stringify(m.leftOut))
    },
    readScope(pluginId, connectionId) {
      return (conn.prepare('SELECT subject_type, subject_id FROM plugin_read_scopes WHERE company_id = ? AND plugin_id = ? AND connection_id = ? ORDER BY subject_type, subject_id')
        .all(companyId, pluginId, connectionId) as Array<{ subject_type: 'department' | 'user'; subject_id: string }>)
        .map(r => ({ type: r.subject_type, id: r.subject_id }))
    },
    setReadScope(pluginId, connectionId, entries, at, by, history) {
      conn.transaction(() => {
        conn.prepare('DELETE FROM plugin_read_scopes WHERE company_id = ? AND plugin_id = ? AND connection_id = ?').run(companyId, pluginId, connectionId)
        for (const e of entries) {
          conn.prepare('INSERT INTO plugin_read_scopes (company_id, plugin_id, connection_id, subject_type, subject_id, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(companyId, pluginId, connectionId, e.type, e.id, by, at)
        }
        addHistory(history)
      })()
    },
    addAccessLog(row) {
      conn.prepare('INSERT INTO plugin_access_log (id, company_id, plugin_id, call, user_id, actor_kind, conversation_id, run_id, refs, status, dropped, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(row.id, companyId, row.pluginId, row.call, row.userId, row.actorKind, row.conversationId, row.runId, row.refs, row.status, row.dropped, row.at)
    },
    pruneAccessLog(keepFrom) {
      return conn.prepare('DELETE FROM plugin_access_log WHERE company_id = ? AND at < ?').run(companyId, keepFrom).changes
    },
    countPaced(pluginId, userId, hour) {
      conn.prepare(`INSERT INTO plugin_call_paced (company_id, plugin_id, user_id, hour, count) VALUES (?, ?, ?, ?, 1)
        ON CONFLICT(company_id, plugin_id, user_id, hour) DO UPDATE SET count = count + 1`).run(companyId, pluginId, userId, hour)
    },
    paced(pluginId, fromHour) {
      return (conn.prepare('SELECT user_id, hour, count FROM plugin_call_paced WHERE company_id = ? AND plugin_id = ? AND hour >= ? ORDER BY hour DESC, user_id')
        .all(companyId, pluginId, fromHour) as Array<{ user_id: string; hour: string; count: number }>).map(r => ({ userId: r.user_id, hour: r.hour, count: r.count }))
    },
    prunePaced(beforeHour) {
      conn.prepare('DELETE FROM plugin_call_paced WHERE company_id = ? AND hour < ?').run(companyId, beforeHour)
    },
    keyRefusal(pluginId) {
      return (conn.prepare('SELECT key_stamp AS stamp, at FROM plugin_key_refusals WHERE company_id = ? AND plugin_id = ?').get(companyId, pluginId) as { stamp: string; at: string } | undefined) ?? null
    },
    setKeyRefusal(pluginId, refused) {
      if (!refused) conn.prepare('DELETE FROM plugin_key_refusals WHERE company_id = ? AND plugin_id = ?').run(companyId, pluginId)
      else conn.prepare(`INSERT INTO plugin_key_refusals (company_id, plugin_id, key_stamp, at) VALUES (?, ?, ?, ?)
        ON CONFLICT(company_id, plugin_id) DO UPDATE SET key_stamp = excluded.key_stamp, at = excluded.at`).run(companyId, pluginId, refused.stamp, refused.at)
    },
    accessLog(pluginId, limit, before) {
      return (conn.prepare(`SELECT id, plugin_id, call, user_id, actor_kind, conversation_id, run_id, refs, status, dropped, at FROM plugin_access_log WHERE company_id = ? AND plugin_id = ?${before ? ' AND (at < ? OR (at = ? AND id < ?))' : ''} ORDER BY at DESC, id DESC LIMIT ?`)
        .all(companyId, pluginId, ...(before ? [before.at, before.at, before.id] : []), limit) as Array<{ id: string; plugin_id: string; call: string; user_id: string; actor_kind: 'human' | 'ai'; conversation_id: string | null; run_id: string | null; refs: string; status: string; dropped: number; at: string }>)
        .map(r => ({ id: r.id, pluginId: r.plugin_id, call: r.call, userId: r.user_id, actorKind: r.actor_kind, conversationId: r.conversation_id, runId: r.run_id, refs: r.refs, status: r.status, dropped: r.dropped, at: r.at }))
    },
    policyAcks(pluginId) {
      return (conn.prepare('SELECT plugin_id, field, property, acknowledged_by, acknowledged_at FROM plugin_policy_acks WHERE company_id = ? AND plugin_id = ? ORDER BY field')
        .all(companyId, pluginId) as Array<{ plugin_id: string; field: string; property: string; acknowledged_by: string; acknowledged_at: string }>)
        .map(r => ({ pluginId: r.plugin_id, field: r.field, property: r.property, acknowledgedBy: r.acknowledged_by, acknowledgedAt: r.acknowledged_at }))
    },
    addPolicyAcks(rows: PluginPolicyAckRow[], history) {
      conn.transaction(() => {
        for (const r of rows) {
          conn.prepare(`
            INSERT INTO plugin_policy_acks (company_id, plugin_id, field, property, acknowledged_by, acknowledged_at) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(company_id, plugin_id, field) DO UPDATE SET property = excluded.property, acknowledged_by = excluded.acknowledged_by, acknowledged_at = excluded.acknowledged_at
          `).run(companyId, r.pluginId, r.field, r.property, r.acknowledgedBy, r.acknowledgedAt)
        }
        addHistory(history)
      })()
    },
    moneyBatches(pluginId) {
      return (conn.prepare('SELECT plugin_id, field, record_type, threshold_yen, window, updated_by, updated_at FROM plugin_money_batches WHERE company_id = ? AND plugin_id = ? ORDER BY field')
        .all(companyId, pluginId) as Array<{ plugin_id: string; field: string; record_type: string; threshold_yen: number; window: string; updated_by: string; updated_at: string }>)
        .map(r => ({ pluginId: r.plugin_id, field: r.field, recordType: r.record_type, thresholdYen: r.threshold_yen, window: r.window, updatedBy: r.updated_by, updatedAt: r.updated_at }))
    },
    saveMoneyBatch(pluginId, field, row, history) {
      conn.transaction(() => {
        if (row === null) {
          conn.prepare('DELETE FROM plugin_money_batches WHERE company_id = ? AND plugin_id = ? AND field = ?').run(companyId, pluginId, field)
        } else {
          conn.prepare(`
            INSERT INTO plugin_money_batches (company_id, plugin_id, field, record_type, threshold_yen, window, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(company_id, plugin_id, field) DO UPDATE SET record_type = excluded.record_type, threshold_yen = excluded.threshold_yen, window = excluded.window, updated_by = excluded.updated_by, updated_at = excluded.updated_at
          `).run(companyId, pluginId, field, row.recordType, row.thresholdYen, row.window, row.updatedBy, row.updatedAt)
        }
        addHistory(history)
      })()
    },
    insertOperation(o) { insertOp(o, null) },
    insertOpenOperation(o) {
      const on = openOn(o.connectionId, o.object, o.externalId as string)
      return conn.transaction(() => {
        // Settled by an older server, which does not know the column.
        conn.prepare(`UPDATE plugin_operations SET open_on = NULL WHERE company_id = ? AND open_on = ? AND state NOT IN (${UNSETTLED})`).run(companyId, on)
        return insertOp(o, on)
      })()
    },
    startedOperationOf(approvalId) {
      const r = conn.prepare(`SELECT ${OP_COLUMNS} FROM plugin_operations WHERE company_id = ? AND approval_id = ? AND state != 'failed'`).get(companyId, approvalId) as OpRow | undefined
      return r ? toOp(r) : null
    },
    startApprovedOperation(o, open) {
      return conn.transaction(() => {
        const started = conn.prepare(`SELECT ${OP_COLUMNS} FROM plugin_operations WHERE company_id = ? AND approval_id = ? AND state != 'failed'`).get(companyId, o.approvalId) as OpRow | undefined
        if (started) return { started: false as const, existing: toOp(started) }
        if (!open) { insertOp(o, null); return { started: true as const } }
        const on = openOn(o.connectionId, o.object, o.externalId as string)
        conn.prepare(`UPDATE plugin_operations SET open_on = NULL WHERE company_id = ? AND open_on = ? AND state NOT IN (${UNSETTLED})`).run(companyId, on)
        return insertOp(o, on) ? { started: true as const } : { started: false as const, existing: null }
      })()
    },
    openOperation(connectionId, object, externalId) {
      const r = conn.prepare(`SELECT ${OP_COLUMNS} FROM plugin_operations WHERE company_id = ? AND open_on = ? AND state IN (${UNSETTLED})`).get(companyId, openOn(connectionId, object, externalId)) as OpRow | undefined
      return r ? toOp(r) : null
    },
    releaseOperation(id) {
      conn.prepare('UPDATE plugin_operations SET open_on = NULL WHERE company_id = ? AND id = ?').run(companyId, id)
    },
    updateOperation(id, changes, at) {
      const current = conn.prepare(`SELECT ${OP_COLUMNS} FROM plugin_operations WHERE company_id = ? AND id = ?`).get(companyId, id) as OpRow | undefined
      if (!current) return
      const pick = <K extends keyof typeof changes>(k: K, now: unknown) => (changes[k] !== undefined ? changes[k] : now)
      conn.prepare(`UPDATE plugin_operations SET state = ?, reason = ?, record_version = ?, undone_by = ?, replaced_by = ?, external_id = ?, record_id = ?, updated_at = ?,
        open_on = CASE WHEN ? IN (${UNSETTLED}) THEN open_on ELSE NULL END WHERE company_id = ? AND id = ?`)
        .run(changes.state ?? current.state, pick('reason', current.reason), pick('recordVersion', current.record_version),
          pick('undoneBy', current.undone_by), pick('replacedBy', current.replaced_by), pick('externalId', current.external_id),
          pick('recordId', current.record_id), at, changes.state ?? current.state, companyId, id)
    },
    operation(id) {
      const r = conn.prepare(`SELECT ${OP_COLUMNS} FROM plugin_operations WHERE company_id = ? AND id = ?`).get(companyId, id) as OpRow | undefined
      return r ? toOp(r) : null
    },
    operationsOn(pluginId, recordId, limit) {
      return (conn.prepare(`SELECT ${OP_COLUMNS} FROM plugin_operations WHERE company_id = ? AND plugin_id = ? AND record_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`)
        .all(companyId, pluginId, recordId, limit) as OpRow[]).map(toOp)
    },
    history(pluginId, limit) {
      return (conn.prepare('SELECT id, plugin_id, action, at, by_user, change FROM plugin_history WHERE company_id = ? AND plugin_id = ? ORDER BY at DESC, rowid DESC LIMIT ?')
        .all(companyId, pluginId, limit) as HistoryRow[]).map(toHistory)
    },
  }
}
