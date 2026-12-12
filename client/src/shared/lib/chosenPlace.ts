// Generic: which of a dialog's offered places is chosen (the Skill dialogs; 「新しい〇〇にする」 has its own rule for one choice).
/**
 * The place a dialog puts what is made in: the member's pick while it is still offered, else the default, else the one
 * choice there is. Worked out on every draw, so 所属 arriving after the dialog opened chooses (Codex review).
 */
export function chosenPlace<P extends { folder: F }, F>(places: { choices: readonly P[]; defaultFolder?: F }, picked: F | undefined): P | undefined {
  const of = (folder: F | undefined) => (folder !== undefined ? places.choices.find(p => p.folder === folder) : undefined)
  return of(picked) ?? of(places.defaultFolder) ?? (places.choices.length === 1 ? places.choices[0] : undefined)
}
