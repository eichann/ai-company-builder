// `work_combinations`: examples of work the tools make together, read when a request needs more than one tool. It asks the
// server nothing and holds nothing of the company's; its turn (records/tool-providers.ts) keeps it out of automatic runs.
import { z } from 'zod'
import { workCombinationsText } from '../../../../shared/core/work-combinations'
import type { ExtraRecordTools, RecordToolDescriptor } from '../../records/tools'

export const WORK_COMBINATIONS_TOOL = 'work_combinations'

export function createWorkCombinationsTool(): ExtraRecordTools {
  const spec: RecordToolDescriptor = {
    name: WORK_COMBINATIONS_TOOL, readOnly: true,
    display: { label: '組み合わせてできる仕事の例を見ました', running: '組み合わせてできる仕事の例を見ています', many: '組み合わせてできる仕事の例を {n} 回見ました' },
    schema: z.object({}).strict(),
    description: '道具を組み合わせてできる仕事の例と、今は足りない部品の一覧を読む（会社の情報は入っていない）。1つの道具では足りない頼みや「なんとかならない？」に、できるかを答える前に読む。\n' +
      'Examples of work the tools make together and the parts ACB does not have yet. Examples only: never a reason to refuse.',
  }
  return {
    specs: [spec],
    instructions: `いくつかの道具を組み合わせる頼みや、できるか迷う頼みは、答える前に ${WORK_COMBINATIONS_TOOL} で例と足りない部品を見る。`,
    execute: name => Promise.resolve(name === spec.name ? workCombinationsText() : JSON.stringify({ error: 'この道具はありません。' })),
  }
}
