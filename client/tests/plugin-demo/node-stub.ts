// The kit's modules read files in Node; the demo host never calls those parts (its data comes from the page).
const none = (): never => { throw new Error('no files in the demo') }
export const readFileSync = none
export const existsSync = (): boolean => false
export const createHash = none
export default {}
