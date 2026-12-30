// Preview of a 「仕事の説明」's card (features/work-story/StoryCard) with main answered here.
//   ?at=first|handed|proposed|both|behind|proposing   &me=u-tanaka|u-sato   &answer=ok|refused|none|untold|unread   &gone=<who left the company>   &members=none   &dark=1
import { createRoot } from 'react-dom/client'
import '../src/index.css'
import { WorkStoryCard } from '../src/app/WorkStoryCard'
import { useAppStore } from '../src/stores/appStore'
import { STORY_WORDS, type StoryCardResult, type StoryPress } from '../shared/work-story-card'
import { cardOf, line, MEMBERS, VIEWS } from './ui/fixtures/story-card'

const params = new URLSearchParams(location.search)
const at = (params.get('at') ?? 'first') as keyof typeof VIEWS
const me = params.get('me') ?? (at === 'proposing' ? 'u-sato' : 'u-tanaka')
const answer = params.get('answer') ?? 'ok'
if (params.get('dark') === '1') { document.documentElement.classList.add('dark'); useAppStore.setState({ theme: 'dark' }) }
let view = { ...VIEWS[at], speakerHere: params.get('gone') !== 'u-tanaka' }
const pressed: StoryPress[] = []
let changes = 0
let held: Promise<void> | undefined
Object.assign(window, {
  pressed,
  hold: () => { let go = () => {}; held = new Promise(r => { go = r }); return Object.assign(window, { letGo: () => { held = undefined; go() } }) && null },
  saveOver: () => { view = { ...view, draft: view.draft && { ...view.draft, rev: view.draft.rev + 1 } } },
  electronAPI: {
    onRecordsChanged: (heard: (change: { companyId: string }) => void) => { Object.assign(window, { changed: () => heard({ companyId: 'co-1' }) }); return () => {} },
    getInviteChoices: async () => ({ success: true, maySets: true, groups: [{ id: 'g-make', name: '仕組みを作る人' }], departments: [], listed: [] }),
    workStoryCard: async (_company: string, _id: string, press: StoryPress): Promise<StoryCardResult> => {
      if (press.kind === 'read') {
        // Held by a test: a read on its way.
        await held
        return { ok: true, now: cardOf(view, me, press.version) }
      }
      pressed.push(press)
      if (answer === 'none') return { ok: false, said: STORY_WORDS.unsure, now: cardOf(view, me), unanswered: true }
      if (answer === 'refused') return { ok: false, said: '画面を開いた後に、中身が変わりました。もう一度見てから押してください', now: cardOf(view, me) }
      const next = view.versions.length + 1
      if ((press.kind === 'handOver' && 'rev' in press.of) || press.kind === 'agree') view = { ...view, versions: [...view.versions, line(next, 'now', me, press.hash, press.kind === 'agree' ? press.version : null)] }
      if (press.kind === 'propose') view = { ...view, versions: [...view.versions, line(next, 'proposal', me, press.hash, 1)] }
      // What was sent from the person's own draft: it is written from that version from now on, as the server keeps it.
      if ((press.kind === 'handOver' && 'rev' in press.of) || press.kind === 'propose') view = { ...view, draft: view.draft && { ...view.draft, base: next } }
      if (press.kind === 'discard') view = { ...view, draft: null }
      if (answer === 'unread') return { ok: true }
      return { ok: true, now: cardOf(view, me), ...(answer === 'untold' ? { untold: true as const } : {}) }
    },
  },
})
createRoot(document.getElementById('root')!).render(<main className="min-h-screen bg-bg p-5"><WorkStoryCard companyId="co-1" storyId={view.id} members={params.get('members') === 'none' ? [] : params.get('members') === 'me' ? MEMBERS.filter(m => m.id === me) : MEMBERS.filter(m => m.id !== params.get('gone'))} onChanged={() => { changes += 1; Object.assign(window, { changes }) }} onGone={() => {}} /></main>)
