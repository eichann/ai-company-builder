'use client'

// 「表に写す」 of one business (server services/sheet-copies.ts; owner decisions 2026-12-23): records the business
// declares a sheet for are copied into a company spreadsheet, in a tab ACB adds. The usual way is one press: the AI
// finds the company's spreadsheet and hands the admin this page with the link (`?tab=settings&sheet=<name>&link=<url>`);
// the page checks who can open it at once and shows what would be added; the admin presses ［認める］ once. Pasting a
// link by hand stays as the way when there is no such page link. The server decides every rule (owner / admin, only a
// file the company alone opens, each call with the admin's own Google account); the page only says what it answered.
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import { Table } from '@phosphor-icons/react'

import { ConfirmDialog } from '@/components/app/confirm-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { pluginsApi, type Member, type PluginSheetsView, type SheetDestinationView, type SheetOpenersView } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { describeError } from '@/lib/errors'
import { formatDateTime } from '@/lib/format'
import { useQuery } from '@/lib/use-query'

type Sheet = PluginSheetsView['sheets'][number]
type Check = SheetOpenersView & { link: string }

/** Why rows could not be emptied, for a person (the server answers a fixed code; anything else reads as the last line). */
export const NOT_EMPTIED_TEXT: Record<string, string> = {
  'keeper-gone': '写し先を決めた人が、いまは管理者ではありません',
  'tab-changed': 'ACB のタブの見出しが、手で変えられています',
  'tab-gone': 'ACB のタブが、表からなくなっています',
  'shape-changed': '業務の表の形が変わりました',
  'approval-ended': 'この表に写すのが、途中で終わりました',
  'reads-again': 'その記録は、またこの表に置けるようになりました',
  'row-moved': '空にする間に、表の行が並べ替えられました。次の見回りでもう一度空にします',
  'not-checked': '空にした後の表を確かめられませんでした。次の見回りでもう一度確かめます',
  'over-cap': '今日の Google の回数が上限になりました。明日また空にします',
  unknown: '空にしたかどうか、Google から答えが返りませんでした。少し待ってから表を開いて確かめてください',
  failed: '空にできませんでした。少し待ってから、もう一度押してください',
}
const notEmptiedText = (reason: string | null) => (reason ? NOT_EMPTIED_TEXT[reason] ?? NOT_EMPTIED_TEXT.failed : NOT_EMPTIED_TEXT.failed)

/** What the check found, and whether ［認める］ may be pressed. */
export function verdictLine(c: Pick<Check, 'verdict' | 'groups'>): { text: string; approvable: boolean } {
  switch (c.verdict) {
    case 'company':
      return { text: '会社の人だけが開ける表です。', approvable: true }
    case 'new-group':
      return { text: `会社の人と、グループ「${c.groups.join('」「')}」の人が開ける表です。認めると、このグループの人も写した内容を見られます。`, approvable: true }
    case 'link':
      return { text: 'リンクを知っている人なら誰でも開ける表です。共有を「会社の人だけ」にしてから、もう一度確かめてください。', approvable: false }
    case 'outside':
      return { text: '会社の外の人も開ける表です。会社の外の人を共有から外してから、もう一度確かめてください。', approvable: false }
    default:
      return { text: 'だれが開けるかを確かめきれませんでした（共有ドライブのグループなど）。会社の人だけが開ける別の表を選んでください。', approvable: false }
  }
}

/** The persons who can open the file, by their name in ACB, or their address when they are not in it. */
const openerNames = (people: readonly string[], members: readonly Member[]) =>
  people.map((email) => members.find((m) => m.email?.toLowerCase() === email)?.name || email)

/** Who can open the file now. Nobody can tell who is in a group: said, not guessed. */
function Openers({ openers, members }: { openers: SheetOpenersView; members: readonly Member[] }) {
  const names = openerNames(openers.people, members)
  return (
    <ul className="list-disc space-y-1 pl-5 text-small text-muted-foreground" aria-label="この表を開ける人">
      {openers.companyWide && <li>会社の全員が開けます。</li>}
      {names.length > 0 && <li>開ける人：{names.join('、')}</li>}
      {openers.groups.length > 0 && <li>開けるグループ：{openers.groups.join('、')}（グループの中にだれがいるかは、ここでは分かりません）</li>}
    </ul>
  )
}

/** What letting the business's viewers-only records into the file means, in one line. */
const VIEWERS_LABEL = 'この表を開ける人には、この業務の「見られる人」だけが見られる記録も見せてよい'
const COMPANY_WIDE_TEXT = '会社の全員が開ける表なので、一部の人だけが見られる記録は写せません。'
const UNSEEN_TEXT: Record<string, string> = {
  'keeper-gone': '写し先を決めた人が、いまは管理者ではないため、この表を開ける人を確かめられていません。写すのをやめて、表を決め直してください。',
  'over-cap': 'この表の見回りの、今日の Google の回数が上限になったため、この表を開ける人を確かめられていません。明日また確かめます。',
}
const FILL_STOPPED_TEXT: Record<string, string> = {
  'keeper-gone': '写し先を決めた人が、いまは管理者ではないため止まっています。写すのをやめて、表を決め直してください。',
  'over-cap': '写し先を決めた人の、今日の Google の回数が上限になったため止まっています。明日、続きから写します。',
  'tab-gone': 'ACB のタブが表からなくなっているため止まっています。写すのをやめて、表を決め直してください。',
  'tab-changed': 'ACB のタブの見出しが手で変えられているため止まっています。写すのをやめて、表を決め直してください。',
}
const fillStoppedText = (code: string) => FILL_STOPPED_TEXT[code] ?? '途中で止まっています。あとで、続きから写します。'
const unseenText = (code: string) => UNSEEN_TEXT[code] ?? 'この表を開ける人を、いま確かめられていません。写した行はそのまま残し、あとでもう一度確かめます。'

export function SheetCopiesSection({ pluginId, nameOf, members }: { pluginId: string; nameOf: (id: string) => string; members: readonly Member[] }) {
  const { companyId } = useCompany()
  const view = useQuery(`plugin-sheets:${companyId}:${pluginId}`, () => pluginsApi.sheets(companyId, pluginId))
  const params = useSearchParams()
  const asked = { sheet: params?.get('sheet') ?? null, link: params?.get('link') ?? null }
  const sheets = view.data?.sheets ?? []
  if (sheets.length === 0) return null
  const onView = (next: PluginSheetsView) => view.setData(() => next)
  return (
    <section className="space-y-3" aria-label="表に写す">
      <h3 className="flex items-center gap-2 text-body font-medium"><Table size={14} />表に写す</h3>
      <p className="text-small text-muted-foreground">
        記録が直されると、会社の表（スプレッドシート）に ACB のタブを足して、そこに写します。写せるのは、会社の人だけが開ける表です。
        写すのは、会社の全員が見られる記録です。{sheets.some((s) => s.viewersChosen) && '業務の「見られる人」だけが見られる記録は、選んだ表にだけ写します。'}
      </p>
      {sheets.map((s) => (
        <SheetCard key={s.name} pluginId={pluginId} sheet={s} nameOf={nameOf} members={members} onView={onView} onReload={view.reload}
          askedLink={asked.sheet === s.name || (asked.sheet === null && sheets.length === 1) ? asked.link : null} />
      ))}
    </section>
  )
}

function SheetCard({ pluginId, sheet, nameOf, members, onView, onReload, askedLink }: {
  pluginId: string
  sheet: Sheet
  nameOf: (id: string) => string
  members: readonly Member[]
  onView: (next: PluginSheetsView) => void
  onReload: () => void
  /** The link the AI handed over in the page's address (checked at once), or null. */
  askedLink: string | null
}) {
  const { companyId } = useCompany()
  const [confirmEnd, setConfirmEnd] = useState(false)
  const end = async () => {
    try {
      onView(await pluginsApi.endSheet(companyId, pluginId, sheet.name))
      toast.success(`「${sheet.label}」を写すのをやめました`)
    } catch (err) {
      toast.error('やめられませんでした', { description: describeError(err) })
      throw err
    }
  }
  return (
    <fieldset className="space-y-3 rounded-control border p-3" aria-label={sheet.label}>
      <legend className="px-1 text-body">{sheet.label}{sheet.typeLabel ? `（${sheet.typeLabel}）` : ''}</legend>
      {sheet.current ? (
        <div className="space-y-2">
          <p role="status" className="text-body">
            {formatDateTime(sheet.current.approvedAt)} に {nameOf(sheet.current.approvedBy)} さんが決めた表に写しています。
          </p>
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm" variant="outline">
              <a href={sheet.current.link} target="_blank" rel="noopener noreferrer">表を開く</a>
            </Button>
            <Button size="sm" variant="outline" onClick={() => setConfirmEnd(true)}>写すのをやめる</Button>
          </div>
          {(sheet.viewersChosen || sheet.current.viewers) && <ViewersPart pluginId={pluginId} sheet={sheet} place={sheet.current} members={members} onView={onView} />}
          <LeftRows pluginId={pluginId} place={sheet.current} onReload={onReload} />
        </div>
      ) : sheet.declared ? (
        <ChoosePlan pluginId={pluginId} sheet={sheet} members={members} onView={onView} askedLink={askedLink} />
      ) : (
        <p className="text-small text-muted-foreground">この業務は、もうこの表を使っていません。</p>
      )}
      {sheet.left.map((place) => (
        <div key={place.id} className="space-y-1 border-t pt-2">
          <p className="text-small text-muted-foreground">
            {place.endedAt ? `${formatDateTime(place.endedAt)} に写すのをやめた表です。` : ''}
            <a className="ml-1 underline" href={place.link} target="_blank" rel="noopener noreferrer">表を開く</a>
          </p>
          <LeftRows pluginId={pluginId} place={place} onReload={onReload} />
        </div>
      ))}
      <ConfirmDialog open={confirmEnd} onOpenChange={setConfirmEnd} title={`「${sheet.label}」を写すのをやめますか？`}
        description={`これからは写しません。もう書いた行は表に残ります。${sheet.current?.viewers?.allowed ? '「見られる人」だけが見られる記録の行と、' : ''}この表に置けなくなった記録の行は、${sheet.current?.viewers?.allowed ? '順に' : 'これまでどおり'}空にします。`}
        confirmLabel="写すのをやめる" cancelLabel="やめる" onConfirm={end} />
    </fieldset>
  )
}

/** Whether the place also takes the records only the business's viewers read: who opens the file now, and one press to let them in or to stop. */
function ViewersPart({ pluginId, sheet, place, members, onView }: {
  pluginId: string
  sheet: Sheet
  place: SheetDestinationView
  members: readonly Member[]
  onView: (next: PluginSheetsView) => void
}) {
  const { companyId } = useCompany()
  const openers = useQuery(`plugin-sheet-openers:${companyId}:${place.id}`, () => pluginsApi.sheetOpeners(companyId, pluginId, sheet.name))
  const [busy, setBusy] = useState(false)
  const allowed = place.viewers?.allowed ?? false
  const now = openers.data
  const mayAllow = !!now && now.verdict === 'company' && !now.companyWide && sheet.viewersChosen
  const choose = async (next: boolean) => {
    setBusy(true)
    try {
      onView(await pluginsApi.chooseSheetViewers(companyId, pluginId, sheet.name, next))
      toast.success(next ? '「見られる人」だけが見られる記録も写します' : '「見られる人」だけが見られる記録を写すのをやめました')
    } catch (err) {
      toast.error('変えられませんでした', { description: describeError(err) })
      openers.reload()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-2 border-t pt-2" aria-label="一部の人だけが見られる記録" role="group">
      <p className="text-small">
        {allowed ? '業務の「見られる人」だけが見られる記録も写しています。この表を開ける人には見えます。'
          : place.viewers?.reason === 'company-wide' ? '会社の全員が開ける表になったので、「見られる人」だけが見られる記録を写すのをやめました。'
            : '業務の「見られる人」だけが見られる記録は、写していません。'}
      </p>
      {place.viewers?.fill && (
        <p role="status" className="text-small">
          前からある記録は、{place.viewers.fill.total}件中{place.viewers.fill.done}件を写しました。{place.viewers.fill.refused > 0 && `${place.viewers.fill.refused}件は写せませんでした（文字が長すぎる、同じ記録の行が2つあるなど）。`}
          {place.viewers.fill.stopped ? fillStoppedText(place.viewers.fill.stopped) : place.viewers.fill.total > place.viewers.fill.done + place.viewers.fill.refused ? '残りは順に写します。' : ''}
        </p>
      )}
      {allowed && place.viewers?.unseen && <p className="text-small text-danger-text">{unseenText(place.viewers.unseen)}</p>}
      {now ? <Openers openers={now} members={members} /> : (
        <p className="text-small text-muted-foreground">{openers.error ? 'この表を開ける人を確かめられませんでした。' : 'この表を開ける人を確かめています。'}</p>
      )}
      {allowed ? (
        <div className="space-y-1">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => choose(false)}>一部の人だけの記録は写さない</Button>
          <p className="text-small text-muted-foreground">やめると、写した行は順に空にします。全員が見られる記録は、これまでどおり写します。会社の全員や外の人が開けるようになったときは、写すのをやめて行を空にします。気づくまで、ふつうは15分ほどかかります。</p>
        </div>
      ) : now && (mayAllow ? (
        <div className="space-y-1">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => choose(true)}>一部の人だけの記録も写す</Button>
          <p className="text-small text-muted-foreground">{VIEWERS_LABEL}ときに押してください。いまある記録も、順に写します。</p>
        </div>
      ) : (
        <p className="text-small text-muted-foreground">
          {now.companyWide ? COMPANY_WIDE_TEXT : now.verdict !== 'company' ? 'この表を開ける人が、決めたときと変わっています。一部の人だけが見られる記録は写せません。' : '先に、業務の「見られる人」を決めてください。'}
        </p>
      ))}
    </div>
  )
}

/** The plan for a sheet not copied yet: who can open the file and what ACB adds, then ［認める］ once. */
function ChoosePlan({ pluginId, sheet, members, onView, askedLink }: {
  pluginId: string
  sheet: Sheet
  members: readonly Member[]
  onView: (next: PluginSheetsView) => void
  askedLink: string | null
}) {
  const { companyId } = useCompany()
  const [link, setLink] = useState(askedLink ?? '')
  const [check, setCheck] = useState<Check | null>(null)
  const [busy, setBusy] = useState(false)
  /** Off until the admin ticks it, for the file shown (another file asks again). */
  const [viewers, setViewers] = useState(false)
  // The newest check asked for: an answer for an older link (the address changed meanwhile) is dropped, never approved.
  const latest = useRef(0)
  const checkLink = async (target: string) => {
    const mine = ++latest.current
    setCheck(null)
    setViewers(false)
    setBusy(true)
    try {
      const r = await pluginsApi.checkSheetFile(companyId, pluginId, sheet.name, target.trim())
      if (mine === latest.current) setCheck({ link: target.trim(), ...r })
    } catch (err) {
      if (mine === latest.current) toast.error('表を確かめられませんでした', { description: describeError(err) })
    } finally {
      if (mine === latest.current) setBusy(false)
    }
  }
  // A link handed over in the page's address is checked at once (reading only): the admin sees the plan, not a form.
  // Each new link in the address is checked again (the plan shown is always the address's own).
  const checkedAsked = useRef<string | null>(null)
  useEffect(() => {
    if (!askedLink || checkedAsked.current === askedLink) return
    checkedAsked.current = askedLink
    setLink(askedLink)
    void checkLink(askedLink)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askedLink])
  const approve = async () => {
    if (!check) return
    setBusy(true)
    try {
      onView(await pluginsApi.approveSheet(companyId, pluginId, sheet.name, check.link, check.verdict === 'new-group' ? check.groups : [], viewers))
      toast.success(`「${sheet.label}」を写す表を決めました`)
    } catch (err) {
      // What was checked may no longer hold (who can open the file changed): checked again before another press.
      setCheck(null)
      toast.error('決められませんでした', { description: `${describeError(err)} もう一度確かめてから押してください。` })
    } finally {
      setBusy(false)
    }
  }
  const line = check ? verdictLine(check) : null
  const inputId = `sheet-link-${sheet.name}`
  return (
    <div className="space-y-3">
      {check && line ? (
        <div className="space-y-2" aria-label="写す表の案">
          <p role="status" className={line.approvable ? 'text-body' : 'text-body text-danger-text'}>{line.text}</p>
          {line.approvable && (
            <ul className="list-disc space-y-1 pl-5 text-small text-muted-foreground">
              <li>表に「ACB：{sheet.label}」というタブを足します（ほかのタブには書きません）。</li>
              <li>同じ名前のタブがもうあるときは、「（2）」のように番号を付けます。前からあるタブには写らないので、式は新しいタブを見るように直してください。</li>
              <li>見出し：{sheet.headings.join('・')}</li>
              <li>あなたの Google のアカウントで足します。</li>
            </ul>
          )}
          {line.approvable && sheet.viewersChosen && (
            <>
              <Openers openers={check} members={members} />
              <label className="flex items-start gap-2 text-small">
                <input type="checkbox" className="mt-1" checked={viewers} disabled={busy || check.companyWide} onChange={(e) => setViewers(e.target.checked)} />
                <span>{VIEWERS_LABEL}</span>
              </label>
              {check.companyWide && <p className="text-small text-muted-foreground">{COMPANY_WIDE_TEXT}</p>}
            </>
          )}
          <div className="flex flex-wrap gap-2">
            {line.approvable && <Button size="sm" disabled={busy} onClick={approve}>認める</Button>}
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setCheck(null)}>別の表にする</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-small text-muted-foreground">
            {busy ? '表を確かめています。' : 'まだ写す表が決まっていません。会社の表のリンクを貼って、確かめてください。'}
          </p>
          <label htmlFor={inputId} className="text-small">表のリンク</label>
          <div className="flex gap-2">
            <Input id={inputId} value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" />
            <Button size="sm" variant="outline" disabled={busy || link.trim() === ''} onClick={() => checkLink(link)}>確かめる</Button>
          </div>
        </div>
      )}
    </div>
  )
}

/** Rows a place still holds that must be emptied, and 「残った内容を消す」 with the pressing admin's own account. */
function LeftRows({ pluginId, place, onReload }: { pluginId: string; place: SheetDestinationView; onReload: () => void }) {
  const { companyId } = useCompany()
  const [confirm, setConfirm] = useState(false)
  if (place.toEmpty === 0) return null
  const empty = async () => {
    try {
      const r = await pluginsApi.emptySheetPlace(companyId, pluginId, place.id)
      if (r.left === 0) toast.success(`${r.emptied} 件の行を空にしました`)
      else toast.warning(`${r.emptied} 件の行を空にしました。まだ ${r.left} 件残っています`, { description: r.reason ? notEmptiedText(r.reason) : 'もう一度押すと、続きを空にします。' })
      onReload()
    } catch (err) {
      toast.error('空にできませんでした', { description: describeError(err) })
      throw err
    }
  }
  return (
    <div className="space-y-1">
      <p role="status" className="text-small">
        この表に置けなくなった記録の行が {place.toEmpty} 件、まだ表に残っています。
        {place.notEmptied > 0 ? `空にできていない理由：${notEmptiedText(place.notEmptiedReason)}。` : 'ACB が順に空にしています。'}
      </p>
      <Button size="sm" variant="destructive" onClick={() => setConfirm(true)}>残った内容を消す</Button>
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title="残った内容を消しますか？"
        description="この表に置けなくなった記録の行を、あなたの Google のアカウントで空にします。ACB の番号だけ残ります。"
        confirmLabel="残った内容を消す" cancelLabel="やめる" onConfirm={empty} />
    </div>
  )
}
