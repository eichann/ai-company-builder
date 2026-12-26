import { create } from 'zustand'
import i18n from '../i18n'
import type { CompanyView } from '../types'
import { canRegisterCompanyFolder, openCompanyFolder, registerCompanyFolder } from '../shared/ipc/allowed-folders'
import { forgetAllShown } from '../shared/lib/shownCache'
import { forgetAllWork } from '../shared/lib/workThrough'
import { endCompanyEra } from '../shared/lib/companyEra'
import { MODEL_EFFORT_OPTIONS as EFFORTS_OF_MODEL, resolveSavedEffort, resolveSavedModel, type AIEffort, type AIModel } from '../shared/lib/aiModels'

// Theme type
export type Theme = 'light' | 'dark'

// Language type
export type Language = 'en' | 'ja'

// Models, effort levels and the defaults for members who have not chosen: lib/aiModels.ts.
export type { AIModel, AIEffort } from '../shared/lib/aiModels'
export { MODEL_EFFORT_OPTIONS, MODEL_LABELS, CLAUDE_MODELS } from '../shared/lib/aiModels'

const readSaved = (key: string): string | null => {
  try { return typeof window !== 'undefined' ? localStorage.getItem(key) : null } catch { return null }
}
const getInitialModel = (): AIModel => resolveSavedModel(readSaved('aiModel'))
/**
 * An effort the model does not support (e.g. xhigh on Opus 4.6) becomes 'high', a level every
 * model supports, instead of relying on the CLI's silent fallback.
 */
const effortFor = (model: AIModel, effort: AIEffort): AIEffort => EFFORTS_OF_MODEL[model].includes(effort) ? effort : 'high'
const getInitialEffort = (): AIEffort => effortFor(getInitialModel(), resolveSavedEffort(readSaved('aiEffort')))

// Get initial chat markdown render setting from localStorage (default ON)
const getInitialChatMarkdownRender = (): boolean => {
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem('chatMarkdownRender')
    if (saved === 'false') return false
    if (saved === 'true') return true
  }
  return true
}

/**
 * 「作業の見え方」 (chat UI memo 2026-12-16, item 7): a finished reply's work folds into one line (`summary`, the default)
 * or shows whole (`all`). This PC only; anything else stored reads as the default.
 */
export type ChatWorkView = 'summary' | 'all'
const getInitialChatWorkView = (): ChatWorkView =>
  typeof window !== 'undefined' && localStorage.getItem('chatWorkView') === 'all' ? 'all' : 'summary'

// Get initial language from localStorage or browser settings
const getInitialLanguage = (): Language => {
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem('language') as Language | null
    if (saved === 'en' || saved === 'ja') {
      return saved
    }
    // Check browser language
    const browserLang = navigator.language.split('-')[0]
    if (browserLang === 'ja') {
      return 'ja'
    }
  }
  return 'ja' // Default to Japanese
}

// Get initial theme from localStorage or system preference
const getInitialTheme = (): Theme => {
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem('theme') as Theme | null
    if (saved === 'light' || saved === 'dark') {
      return saved
    }
    // Check system preference
    if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark'
    }
  }
  return 'light'
}

interface AppState {
  // Theme state
  theme: Theme

  // Language state
  language: Language

  // Company state
  currentCompany: CompanyView | null
  /** The company the selector starts with (a switch to a company this computer does not know yet). */
  companyToChoose: string | null
  /** What the selector says when a remembered company was not opened because this computer could not tell whose its folder is. */
  notReopenedWhy: string | null
  /** The company of the last session is being reopened (App.tsx): its answer is still wanted. */
  reopening: boolean

  // AI model state
  aiModel: AIModel
  aiEffort: AIEffort

  // Chat: render assistant messages as decorated markdown (vs raw text)
  chatMarkdownRender: boolean
  /** How a finished reply's work shows (「まとめだけ」 or 「全部見る」). */
  chatWorkView: ChatWorkView

  // Actions
  toggleTheme: () => void
  setLanguage: (language: Language) => void
  setAIModel: (model: AIModel) => void
  setAIEffort: (effort: AIEffort) => void
  setCurrentCompany: (company: CompanyView | null) => void
  addCompany: (company: CompanyView) => void
  /** Closes the company on screen and shows the selector with that company chosen. */
  chooseCompany: (companyId: string, why?: string | null) => void
  startReopening: () => void
  /** The member chooses a company instead (or signed out): the answer on its way changes nothing. */
  stopReopening: () => void
  /** The answer: `company` to open, or null with why it was not. Nothing after `stopReopening` or once a company is open. */
  finishReopening: (company: CompanyView | null, why: string | null) => void

  // Chat markdown rendering toggle
  setChatMarkdownRender: (enabled: boolean) => void
  setChatWorkView: (view: ChatWorkView) => void
}

/** The company on screen changes (or goes: a sign-out): what was remembered of it goes, and its era ends. */
function leaveCompanyOnScreen(): void {
  endCompanyEra()
  forgetAllShown()
  forgetAllWork()
}

export const useAppStore = create<AppState>((set, get) => ({
  theme: getInitialTheme(),
  language: getInitialLanguage(),
  aiModel: getInitialModel(),
  aiEffort: getInitialEffort(),
  currentCompany: null,
  companyToChoose: null,
  notReopenedWhy: null,
  reopening: false,
  chatMarkdownRender: getInitialChatMarkdownRender(),
  chatWorkView: getInitialChatWorkView(),

  toggleTheme: () => {
    const newTheme = get().theme === 'dark' ? 'light' : 'dark'
    localStorage.setItem('theme', newTheme)
    if (newTheme === 'dark') {
      document.documentElement.classList.add('dark')
    } else {
      document.documentElement.classList.remove('dark')
    }
    set({ theme: newTheme })
  },

  setLanguage: (language) => {
    localStorage.setItem('language', language)
    i18n.changeLanguage(language)
    set({ language })
  },

  setAIModel: (model) => {
    localStorage.setItem('aiModel', model)
    const effort = effortFor(model, get().aiEffort)
    if (effort !== get().aiEffort) localStorage.setItem('aiEffort', effort)
    set({ aiModel: model, aiEffort: effort })
  },

  setAIEffort: (effort) => {
    localStorage.setItem('aiEffort', effort)
    set({ aiEffort: effort })
  },

  setCurrentCompany: (company) => {
    if (company?.rootPath && canRegisterCompanyFolder()) {
      void openCompanyFolder(company.id, company.rootPath)
    }
    // Another company or none (sign-out sets none): no view shows what it remembered of the last one, no list keeps
    // its place or a 取り消す, and an answer still on its way lands nowhere (tasks-ui.md "Working through a list").
    if (company?.id !== get().currentCompany?.id) leaveCompanyOnScreen()
    set({ currentCompany: company, companyToChoose: null, notReopenedWhy: null })
  },

  addCompany: (company) => {
    if (company.rootPath && canRegisterCompanyFolder()) {
      registerCompanyFolder(company.rootPath)
    }
    if (company.id !== get().currentCompany?.id) leaveCompanyOnScreen()
    set({ currentCompany: company, companyToChoose: null, notReopenedWhy: null })
  },

  chooseCompany: (companyId, why = null) => {
    get().setCurrentCompany(null)
    set({ companyToChoose: companyId, notReopenedWhy: why })
  },

  startReopening: () => set({ reopening: true }),
  stopReopening: () => set({ reopening: false }),
  finishReopening: (company, why) => {
    if (!get().reopening) return
    set({ reopening: false })
    if (get().currentCompany) return
    if (company) get().setCurrentCompany(company)
    else set({ notReopenedWhy: why })
  },

  setChatMarkdownRender: (enabled) => {
    localStorage.setItem('chatMarkdownRender', String(enabled))
    set({ chatMarkdownRender: enabled })
  },

  setChatWorkView: (view) => {
    localStorage.setItem('chatWorkView', view)
    set({ chatWorkView: view })
  },
}))
