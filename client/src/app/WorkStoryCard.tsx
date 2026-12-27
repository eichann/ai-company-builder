// A 「仕事の説明」 on its record's page: the work-story feature's card with the minutes feature's ［招待する］ window (the
// same list 「この人たちだけ」), composed here because features do not import each other. Both are read when first drawn.
import { lazyPart } from '../shared/ui/lazyPart'
import { STORY_WORDS } from '../../shared/work-story-card'

const StoryCard = lazyPart(() => import('../features/work-story/StoryCard').then(m => m.StoryCard))
const InviteDialog = lazyPart(() => import('../features/minutes/components/InviteDialog').then(m => m.InviteDialog))

export function WorkStoryCard({ companyId, storyId, members, onChanged, onGone }: {
  companyId: string
  storyId: string
  members: ReadonlyArray<{ id: string; name: string }>
  onChanged: () => void
  onGone: () => void
}) {
  return <StoryCard companyId={companyId} storyId={storyId} members={members} onChanged={onChanged} onGone={onGone}
    renderInvite={(version, done) => (
      <InviteDialog of={{ title: STORY_WORDS.invite, note: STORY_WORDS.inviteNote }} companyId={companyId} meetingId={storyId} version={version} members={members} onDone={done} />
    )} />
}
