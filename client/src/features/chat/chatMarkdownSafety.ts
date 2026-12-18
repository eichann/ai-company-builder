import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import remarkGfm from 'remark-gfm'
import { ChatMarkdownImage } from './components/ChatMarkdownImage'

/**
 * The react-markdown props that keep chat output from loading anything: GFM, raw HTML
 * dropped (`skipHtml`; never add rehype-raw here) and images as placeholders. Shared by
 * MarkdownMessage and its test so the test exercises the configuration that ships.
 * `remarkCjkFriendly` (after GFM, as its docs order it) only relaxes when `**` next to Japanese
 * punctuation counts as bold (`…、**用紙（型）**をつくります`); it parses, it adds no HTML.
 */
export const chatMarkdownSafety = {
  remarkPlugins: [remarkGfm, remarkCjkFriendly],
  skipHtml: true,
  components: { img: ChatMarkdownImage },
} as const
