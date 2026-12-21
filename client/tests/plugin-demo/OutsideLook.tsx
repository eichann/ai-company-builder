// DEMO ONLY: how the outside systems would show the record the plugin's screen is about — a plain deal card and a plain
// spreadsheet, neither copied from any product — beside the screen, so one sees a cell change there after it was changed
// in ACB. It draws what the assumed ops' world holds for each system (demo/assumed-ops.ts `outsideCell`), which an ACB
// change reaches a moment later.
import { DialogCloseButton } from '../../src/shared/ui/Dialog'
import type { AssumedOps, OutsideCell, OutsideSystem } from '../../../plugin-kit/src/demo/assumed-ops'
import type { TypeDefinition } from '../../../plugin-kit/src/contract'

interface Row { id: string; name: string }
interface Props { systems: OutsideSystem[]; assumed: AssumedOps; type: TypeDefinition; recordId: string; title: string; rows: Row[]; onClose: () => void }

const time = (iso: string) => new Date(iso).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' })

export function OutsideLook({ systems, assumed, type, recordId, title, rows, onClose }: Props) {
  const word = (field: string, v: unknown) => type.fields[field]?.optionLabels?.[String(v)] ?? (typeof v === 'number' ? v.toLocaleString('ja-JP') : v == null || v === '' ? '—' : String(v))
  const label = (field: string) => type.fields[field]?.label ?? field
  const look = (c: OutsideCell) => (c.writing ? 'writing' : c.changedAt ? 'changed' : undefined)
  const card = (o: OutsideSystem) => (
    <dl className="demo-out-card">
      {o.fields.map(f => { const c = assumed.outsideCell(o.label, recordId, f); return (
        <div key={f} data-cell={look(c)}><dt>{label(f)}</dt><dd>{word(f, c.value)}</dd><dd className="demo-out-when">{c.writing ? '書いています…' : c.changedAt ? `${time(c.changedAt)} に変わりました` : ''}</dd></div>
      ) })}
    </dl>
  )
  const sheet = (o: OutsideSystem) => {
    const fields = [...(o.rate ? [o.rate.field, o.rate.times] : o.fields)]
    return (
      <table className="demo-out-sheet">
        <thead><tr><th scope="col">お客さま</th><th scope="col">{label(fields[0])}</th>{o.rate && <th scope="col">{o.rate.label}</th>}{fields.slice(1).map(f => <th key={f} scope="col">{label(f)}</th>)}{o.rate && <th scope="col">{o.rate.total}</th>}</tr></thead>
        <tbody>
          {rows.map(r => {
            const cells = fields.map(f => assumed.outsideCell(o.label, r.id, f))
            const rate = o.rate ? o.rate.values[String(cells[0].value)] ?? 0 : 0
            const either = cells.find(c => c.writing) ?? cells.find(c => c.changedAt)
            return (
              <tr key={r.id} data-here={r.id === recordId || undefined}>
                <th scope="row">{r.name}</th><td data-cell={look(cells[0])}>{word(fields[0], cells[0].value)}</td>
                {o.rate && <td data-cell={look(cells[0])}>{rate.toFixed(1)}</td>}
                {fields.slice(1).map((f, i) => <td key={f} data-cell={look(cells[i + 1])}>{word(f, cells[i + 1].value)}</td>)}
                {o.rate && <td data-cell={either && look(either)}>{Math.round(rate * Number(cells[1].value ?? 0)).toLocaleString('ja-JP')}</td>}
              </tr>
            )
          })}
        </tbody>
      </table>
    )
  }
  return (
    <aside className="demo-out" aria-label="デモ：外のサービスでの見え方">
      <header><div><h2>デモ：外のサービスでの見え方</h2><p>色の付いた所が、ACB から書いた所です。作りものの画面で、本物の見た目ではありません。</p></div><DialogCloseButton onClick={onClose} /></header>
      {systems.map(o => <section key={o.label}><h3>{o.label}<span>{o.look === 'card' ? title : '今月の見込み'}</span></h3>{o.look === 'card' ? card(o) : sheet(o)}</section>)}
    </aside>
  )
}
