/**
 * A path a member (or a teammate, or the server) named, as the git pathspec that means exactly
 * that path — a file, or a folder and what is under it. Without `:(literal)` git reads `*`, `?`
 * and `[…]` as a pattern and a leading `:` as pathspec magic, so a file called `a*.md` or
 * `note[1].md` made sync restore, add, remove or check out its look-alikes (`ab.md`,
 * `note1.md`) too, over the member's work (audit 2026-12-05 中18 follow-up). The prefix also
 * means the argument never starts with `-`; callers still put every path after `--`.
 *
 * For every git command that takes pathspecs after `--` (add, rm, checkout, diff, ls-files,
 * ls-tree, log, show, status). Not for commands that take plain file names (update-index,
 * hash-object): they would read the prefix as part of the name. Not for check-ignore either: it
 * refuses the prefix, yet reads a leading `:` as magic, so its paths go as `./<path>`. Not under
 * `--literal-pathspecs` either (it turns all magic off, the prefix included). Pathspecs that are
 * patterns on purpose (`:(exclude,glob)…`, case-insensitive `:(literal,icase)<folder>/`, `.`)
 * are written where they are used.
 */
export function literalPathspec(repoPath: string): string {
  return `:(literal)${repoPath}`
}

export function literalPathspecs(repoPaths: readonly string[]): string[] {
  return repoPaths.map(literalPathspec)
}
