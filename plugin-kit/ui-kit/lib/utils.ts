import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'
// The token font sizes (text-small, text-body…) are sizes, not colours: tell tailwind-merge so it keeps both.
const merge = extendTailwindMerge({ extend: { classGroups: { 'font-size': [{ text: ['caption', 'small', 'body', 'title', 'heading', 'page'] }] } } })
export const cn = (...inputs: ClassValue[]) => merge(clsx(inputs))
