/** 「仕事の説明」's wiring (services/work-stories.ts). Part of the composition root. */
import type { ServiceRecordWriter } from '../services/record-engine'
import type { ConcernedReading } from '../services/record-access'
import { createWorkStories } from '../services/work-stories'
import type { CompositionShared } from './shared'

export function wireWorkStories(deps: {
  shared: CompositionShared
  concerned: ConcernedReading
  serviceRecords: ServiceRecordWriter
  /** 「使う機能」, or a migration that keeps the type 「見るだけ」. */
  typeOff: (companyId: string, type: string) => boolean
}) {
  return createWorkStories({ ...deps.shared, concerned: deps.concerned, writer: deps.serviceRecords, typeOff: deps.typeOff })
}
