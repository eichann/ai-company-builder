/**
 * The paths a plugin package may hold (plugins.md "Package folders"), for
 * whoever writes a received package to disk (the app, plan C2): a path the
 * server hands over is written only when it is one of these — so a package
 * can never name a place outside its own folder. The shelf
 * (`server/src/adapters/plugin-shelf.ts`) reads folders by the same grammar.
 */

// One grammar for the shelf, the kit and the app: the names inside each folder, and the paths built from them.
/** A type's file name in `types/`; the group is the type's id. */
export const PLUGIN_TYPE_NAME_RE = /^([a-z][a-z0-9_]{0,39})\.md$/
/** A step's file name in `steps/`. */
export const PLUGIN_STEP_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}\.md$/
/** A 業務の関数's file name in `functions/`, and a program's in `programs/`. */
export const PLUGIN_SCRIPT_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}\.js$/
export const PLUGIN_UI_DIR_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
export const PLUGIN_UI_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\.(?:html|js|mjs|css|json|svg|png|jpg|jpeg|gif|webp|woff|woff2)$/

/** `<folder>/<name>`, the name by its own rule. */
const inFolder = (folder: string, name: RegExp) => new RegExp(`^${folder}\\/${name.source.slice(1)}`)
const TYPE_FILE_RE = inFolder('types', PLUGIN_TYPE_NAME_RE)
export const STEP_FILE_RE = inFolder('steps', PLUGIN_STEP_NAME_RE)
/** A 業務の関数's file (plugin-compute-declaration.ts). */
export const FUNCTION_FILE_RE = inFolder('functions', PLUGIN_SCRIPT_NAME_RE)
/** A plugin's program (plugin-program-declaration.ts). */
export const PROGRAM_FILE_RE = inFolder('programs', PLUGIN_SCRIPT_NAME_RE)
/** `ui/` at most three folders deep. */
export const PLUGIN_UI_MAX_DIRS = 3

/** A package's folder name: `<id>@<version>`. */
export const PLUGIN_PACKAGE_DIR_RE = /^[a-z][a-z0-9-]{0,39}@\d{1,4}\.\d{1,5}\.\d{1,6}$/

/** True when `path` (relative, `/`-separated) is a file a package may hold. */
export function isPluginPackagePath(path: string): boolean {
  if (typeof path !== 'string' || path.length > 400) return false
  if (path === 'plugin.yaml' || path === 'mapping.yaml' || path === 'signature.yaml') return true
  if (TYPE_FILE_RE.test(path) || STEP_FILE_RE.test(path) || FUNCTION_FILE_RE.test(path) || PROGRAM_FILE_RE.test(path)) return true
  const parts = path.split('/')
  if (parts[0] !== 'ui' || parts.length < 2 || parts.length > PLUGIN_UI_MAX_DIRS + 2) return false
  const file = parts[parts.length - 1]
  return parts.slice(1, -1).every(d => PLUGIN_UI_DIR_RE.test(d)) && PLUGIN_UI_FILE_RE.test(file)
}

/** The most a package's files may come to together: the app refuses a bigger one whole. */
export const PACKAGE_MAX_BYTES = 12 * 1024 * 1024
