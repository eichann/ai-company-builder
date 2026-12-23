/**
 * A business plugin's screens as the app places them (stage 4b, plan A6,
 * `.claude/rules/plugin-frame.md` "The four slots"): what main answers the
 * renderer for `plugins:screens`. Types and words only: the declaration's
 * parser stays in main (`electron/features/plugins/screens.ts`), out of the
 * renderer's bundle.
 */
import type { PluginUi } from '../../shared/core/plugin-declaration'
import type { PluginPackageRef } from './plugin-bridge'

/** A declared place. `entry: null`: this app cannot show it, a newer one can (`PLUGIN_NEEDS_APP_TEXT` in its place). */
type Shown<P extends { entry: string }> = Omit<P, 'entry'> & { entry: string | null }

export interface PluginScreens {
  plugin: PluginPackageRef
  /** The plugin's own name (its declaration's `label`). */
  label: string
  /** The app part its declaration asks (`ui.app`, 1 when not said), read from the verified package (never from the frame). */
  uiApp: number
  tab: Shown<NonNullable<PluginUi['tab']>> | null
  peek: PluginUi['peek']
  recordSections: Array<Shown<PluginUi['recordSections'][number]>>
  fileActions: Array<Shown<PluginUi['fileActions'][number]>>
}

export type PluginScreensResult =
  | { success: true; screens: PluginScreens[] }
  | { success: false; error: string }

export const PLUGIN_SCREENS_OFFLINE_TEXT = 'プラグインの画面を読み込めませんでした。'
export const PLUGIN_NEEDS_APP_TEXT = 'この画面を使うには、ACB アプリの更新が要ります。'
/** The screen runs, but called an operation this app or the server does not have (a later one, or a mistake in the screen). */
export const PLUGIN_PART_MISSING_TEXT = {
  app: 'この画面の一部は、いまは使えません。ACB アプリを新しくしても変わらなければ、管理者に相談してください。',
  server: 'この画面の一部は、いまは使えません。管理者に相談してください。',
} as const
