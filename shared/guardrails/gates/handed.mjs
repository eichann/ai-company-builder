// What a read operation hands a plugin's screen (and later the phone and the official AI): a record built from the
// handed fields only (design 「業務の操作の口をひとつに」 rule 1). Only the door's handed.ts makes one; a cast into it
// elsewhere is a lint error.
export default { file: 'server/src/services/operations/handed.ts', types: ['HandedRecord'] }
