// Preview of 「仕事の説明」 (features/work-story/WorkStoryView): the real view on fictional recruiting work.
//   ?at=talking   on the way: three of the boxes were talked about      ?at=done      every box was
//   ?at=big       a large work (&n=300 boxes, in groups of ten)        ?at=bigger    …against one with a box less
//   ?at=compared  a proposal, against the version it is based on        ?dark=1       the dark theme
//   ?at=renamed   one of its groups has another name
//   ?at=proposed  the same not agreed to yet, on a page that tells the title itself
import { createRoot } from 'react-dom/client'
import '../src/index.css'
import { WorkStoryView } from '../src/features/work-story/WorkStoryView'
import { COMPARED, DONE, large, TALKING } from './ui/fixtures/work-stories'

const params = new URLSearchParams(location.search)
const isDark = params.get('dark') === '1'
document.documentElement.classList.toggle('dark', isDark)
const grouped = (name: string) => ({ ...DONE, flow: `${DONE.flow}\n  subgraph g["${name}"]\n    s4\n    s5\n    s6\n  end` })
const n = Number(params.get('n') ?? 300)
const shown = { talking: { story: TALKING }, done: { story: DONE }, compared: { story: COMPARED, base: DONE }, proposed: { story: COMPARED, base: DONE, names: { before: '今の仕事', now: '提案' }, heading: false }, renamed: { story: grouped('会って決める'), base: grouped('面接') }, big: { story: large(n) }, bigger: { story: large(n), base: large(n - 1) } }[params.get('at') ?? 'done']!

createRoot(document.getElementById('root')!).render(
  <main className="h-screen overflow-y-auto bg-bg p-4"><WorkStoryView {...shown} isDark={isDark} /></main>,
)
