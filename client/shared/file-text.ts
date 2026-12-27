/**
 * What reading a file as text answers. Main decides it from the bytes (electron/features/fs/text-file.ts), never from the
 * name: a file that would not go back to the same bytes is `NotText`, which no screen can take for text.
 */
export interface NotText { notText: true }
/** The file's text; null when there is none; `NotText` when it is there and is not text (Excel, a Shift_JIS CSV, …). */
export type FileText = string | null | NotText

export const NOT_TEXT: NotText = { notText: true }

export const isNotText = (read: FileText): read is NotText => typeof read === 'object' && read !== null

/** For a screen that only shows or parses the text: a file that is not text has none to show. Saving over it is refused by main. */
export const textOrNull = (read: FileText): string | null => (isNotText(read) ? null : read)
