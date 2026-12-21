// The approver's phone, for a demo whose script plays an approval (`press: { approval: … }`): the only place in the demo
// where someone approves. It stands for ACB on the approver's phone and is no part of the plugin's screen, which only
// learns the outcome (approvals.status).
import { DeviceMobile } from '@phosphor-icons/react'

export interface PhoneRequest { id: string; approver: string; asker: string; title: string; lines: Array<{ label: string; before: string; after: string }> }

export function ApproverPhone({ request, glow, onPress }: { request: PhoneRequest; glow: string | null; onPress: (label: string) => void }) {
  const button = (label: string, look: string) => (
    <button type="button" className={`flex-1 rounded-control px-3 py-2 text-body font-semibold ${look}`} data-acb-demo-target={glow === label ? '' : undefined}
      style={glow === label ? { outline: '3px solid #f5a524', outlineOffset: 2 } : undefined} onClick={() => onPress(label)}>{label}</button>
  )
  return (
    <section className="demo-phone" aria-label={`${request.approver}のスマホ（デモ）`}>
      <p className="demo-phone-owner"><DeviceMobile size={14} aria-hidden />{request.approver}のスマホ（デモ）</p>
      <div className="demo-phone-screen flex flex-col gap-2 bg-surface-raised text-body text-text">
        <p className="text-caption text-text-muted">承認のお願い・{request.asker}より</p>
        <h2 className="text-title font-semibold">{request.title}</h2>
        <dl className="flex flex-col gap-1 rounded-control bg-surface-sunken p-2 text-small">
          {request.lines.map(l => (
            <div key={l.label} className="flex items-baseline justify-between gap-2"><dt className="text-text-muted">{l.label}</dt><dd className="font-semibold">{l.before && <span className="font-normal text-text-muted">{l.before} → </span>}{l.after}</dd></div>
          ))}
        </dl>
        <div className="flex gap-2">{button('差し戻す', 'border border-border-control bg-surface')}{button('承認する', 'bg-primary text-on-primary')}</div>
      </div>
    </section>
  )
}
