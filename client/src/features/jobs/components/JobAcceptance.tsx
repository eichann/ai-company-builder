// One job waiting for its responsible person's 「受け取る」 (jobs.md "The screens"; UX check 12-23 ★4): its words (a few
// lines first, the rest behind ［くわしく］) and one button — in 「定期の仕事」 and in the 受け箱's card alike. A job choosing
// a place outside goes on to the picker; a hidden definition says why honestly: this ACB cannot read it (update), or a
// place the member does not read now.
import { Button, SubHeading } from '../../../shared/ui/primitives'
import type { MyJob } from '../../../../shared/jobs'
import { placeLine } from '../model'
import { JobWordsList } from './JobWordsList'

/** Said when this app cannot read the job's shape (the server's `needsUpdate`, or one it sent anyway). */
export const JOB_NEEDS_UPDATE_TEXT = 'この ACB では、この仕事の内容を表示できません。ACB を新しくしてください。新しくすると、ここで受け取れます。'

export function JobAcceptance({ job, busy, onAccept }: { job: MyJob; busy: boolean; onAccept: (job: MyJob) => void }) {
  const toAccept = job.toAccept
  if (!toAccept) return null
  return (
    <div className="space-y-3">
      <SubHeading>{toAccept.why === 'place' ? 'できたものを置く先を選び直してください' : '受け取りを待っています'}：{job.name}</SubHeading>
      {placeLine(job) && <p className="text-body text-text">{placeLine(job)}</p>}
      {toAccept.definition ? (
        <>
          <JobWordsList definition={toAccept.definition} label={`「${job.name}」の内容`} />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" disabled={busy || !toAccept.fingerprint} onClick={() => onAccept(job)}>
              {toAccept.why === 'place' ? '置き先を選び直す' : job.deliverTo ? '置き先を選んで受け取る' : 'この内容で引き受ける'}
            </Button>
            <span className="text-small text-text-muted">
              {job.deliverTo ? '押すと、置き先を選ぶ画面が開きます。選んだ1か所だけに、あなたの名前で置きます。' : '引き受けると、この内容のとおりにあなたの名前で動きます。違うときは管理者に知らせてください。'}
            </span>
          </div>
        </>
      ) : toAccept.needsUpdate ? (
        <p role="status" className="text-body text-text">{JOB_NEEDS_UPDATE_TEXT}</p>
      ) : (
        <p className="text-body text-text-muted">この仕事には、あなたが今は見られない場所が含まれているため、内容を表示できません。管理者に確かめてください。</p>
      )}
    </div>
  )
}
