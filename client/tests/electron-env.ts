/**
 * The environment a real Electron is started with from a test. `ELECTRON_RUN_AS_NODE` is left out, never set to '': on
 * Windows a variable that is there counts even when it is empty, and Electron would start as plain Node.
 */
export function electronEnv(more: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: '--import tsx', ...more }
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[name]
  return env
}
