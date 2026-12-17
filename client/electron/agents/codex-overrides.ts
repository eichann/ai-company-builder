// Codex's process-local overrides for a text-only job (one-shots, the second opinion, the Web reader, hand-off memos,
// chat titles): the shell, apply_patch, plugins, skills, MCP apps, memories… off; never the user's Codex configuration
// written or credentials copied. A leaf: codex.ts (titles) and codex-text.ts both read it.
const disabledFeatures = ['shell_tool', 'unified_exec', 'shell_snapshot', 'apply_patch_freeform', 'apps', 'plugins', 'remote_plugin', 'hooks', 'codex_hooks', 'plugin_hooks', 'memories', 'memory_tool', 'multi_agent', 'multi_agent_v2', 'collab', 'code_mode', 'js_repl', 'browser_use', 'computer_use', 'image_generation', 'imagegenext', 'view_image', 'skill_search', 'tool_search', 'request_permissions', 'request_permissions_tool', 'goals']

export const CODEX_TEXT_OVERRIDES = [
  ...disabledFeatures.map(name => `features.${name}=false`),
  // The feature switch alone does not turn sub-agents off (measured on 0.177.4: `agents.enabled` does, unless v2 is on).
  'agents.enabled=false',
  'features.skip_host_skill_discovery=true', 'skills.include_instructions=false', 'skills.bundled.enabled=false',
  'project_doc_max_bytes=0', 'web_search="disabled"', 'tools.update_plan.enabled=false',
  'tools.experimental_request_user_input.enabled=false', 'include_apps_instructions=false',
]

/**
 * A chat thread's config without Codex's sub-agents (`spawn_agent`; chat-and-agents.md "Sub-agents"). A sub-agent's
 * calls arrive on its own thread, which the app does not follow: the emergency stop's check and the AI action log would
 * not see them. Measured on 0.177.4 (2026-12-17): on by default; `agents.enabled: false` turns it off unless
 * `features.multi_agent_v2` is on (the member's config may turn it on), so that is turned off too; `features.multi_agent`
 * is the older versions' switch. Dotted keys, so the member's other settings in those tables stay.
 */
export const CODEX_NO_SUBAGENTS: Readonly<Record<string, false>> = Object.freeze({
  'agents.enabled': false,
  'features.multi_agent': false,
  'features.multi_agent_v2': false,
})
