// How an approval request (承認のお願い) moves: its six states, its actions and the one transition function; the
// database's check of its moves and the record engine's list are made from it.
export default { file: 'shared/core/approval-machine.ts', types: ['ApprovalState', 'ApprovalAction', 'ApprovalNext'] }
