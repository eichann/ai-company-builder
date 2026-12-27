import { defaultUrlTransform } from 'react-markdown'
import { keepRecordMentions } from '../../../shared/record-mentions'
import { chatMarkdownSafety } from './chatMarkdownSafety'
import { companyFilesInText, keepCompanyFiles } from './companyFileLinks'

/**
 * The react-markdown props with which a reply's links are read, for ChatLink to draw: a record's address and a company
 * file's reach it as they are, every other one is checked as react-markdown does.
 */
export function chatLinkReading(rootPath: string | undefined) {
  return {
    remarkPlugins: [...chatMarkdownSafety.remarkPlugins, companyFilesInText(rootPath)],
    urlTransform: keepCompanyFiles(rootPath, keepRecordMentions(defaultUrlTransform)),
  }
}
