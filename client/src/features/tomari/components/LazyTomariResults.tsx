// What shows only once a handed consultation has something to show (its report, 「作ったもの」, a finishing's line, what a line of とまり's is about),
// loaded when it first shows: the renderer JS loaded at start has a budget (scripts/check-bundle-size.mjs).
import { lazy, Suspense, type ComponentProps } from 'react'

const parts = () => import('./TomariResults')
const ReportLine = lazy(() => parts().then(m => ({ default: m.TomariReportLine })))
const MadeList = lazy(() => parts().then(m => ({ default: m.TomariMadeList })))
const FinishLine = lazy(() => parts().then(m => ({ default: m.TomariFinishLine })))
const LineAbout = lazy(() => parts().then(m => ({ default: m.TomariLineAbout })))

type Parts = typeof import('./TomariResults')

export function LazyTomariReportLine(props: ComponentProps<Parts['TomariReportLine']>) {
  return <Suspense fallback={null}><ReportLine {...props} /></Suspense>
}
export function LazyTomariMadeList(props: ComponentProps<Parts['TomariMadeList']>) {
  return <Suspense fallback={null}><MadeList {...props} /></Suspense>
}
export function LazyTomariFinishLine(props: ComponentProps<Parts['TomariFinishLine']>) {
  return <Suspense fallback={null}><FinishLine {...props} /></Suspense>
}
export function LazyTomariLineAbout(props: ComponentProps<Parts['TomariLineAbout']>) {
  return <Suspense fallback={null}><LineAbout {...props} /></Suspense>
}
