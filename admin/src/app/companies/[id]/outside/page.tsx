import { redirect } from 'next/navigation'

// 「外から届く知らせ」 moved (管理画面の整理 段3, owner decision D2): who a kind of work goes to and how the works ended are
// on each business's page, the endpoints and the events on each connector's. Old links lead to 「業務」, which says so.
export default async function OutsideMoved({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  redirect(`/companies/${encodeURIComponent(id)}/business`)
}
