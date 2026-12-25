// Whether a card can show a value just as it is sent. Pure.

/**
 * A value the card could not show as it is sent: a nested JSON value (read as `\u0000`) or a character that is invisible
 * or turns text around (control, zero-width, soft hyphen, word joiner, bidirectional marks, the line and paragraph
 * separators that look like no break). A line break and a tab are shown as they are. The zero-width joiner is the one
 * exception, and only inside an emoji sequence (👩‍💻), where it is what the emoji is (`PRESS_ZWJ_BAD_RE`).
 */
// eslint-disable-next-line no-control-regex -- the point is to find control characters
const PRESS_VALUE_BAD_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200c\u200e\u200f\u2028\u2029\u202a-\u202e\u2060\u2066-\u2069\ufeff]/
/** A zero-width joiner not between two parts of an emoji (an emoji, its variation selector or skin tone, then another emoji). */
const PRESS_ZWJ_BAD_RE = /(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}]\ufe0f?)\u200d|\u200d(?!\p{Extended_Pictographic})/u

/** Whether the card can show this text as it is (`PRESS_VALUE_BAD_RE`, `PRESS_ZWJ_BAD_RE`): a file's name on the card, too. */
export const pressValueShowable = (value: string): boolean => !PRESS_VALUE_BAD_RE.test(value) && !PRESS_ZWJ_BAD_RE.test(value)
