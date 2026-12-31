#!/usr/bin/env bash
# Decide which CI jobs a change needs. Writes `<area>=true|false` lines to
# $GITHUB_OUTPUT (stdout when unset) for: sync, client, clientmac, ui, perf,
# universal, server, admin, model, kit; and `draft=true|false` (a draft pull
# request: the Merge gate fails so it cannot be merged on a run that checked nothing).
#
# Owner decision 2026-12-23 (macOS runners and the PR queue were the bottleneck):
# - Pull requests are filtered by path, and run no macOS job except the sync
#   harness when sync's inputs change: clientmac, perf and universal are always
#   false on a pull request. A draft pull request runs nothing (env PR_DRAFT=true):
#   its checks run once it is marked ready for review.
# - A push to main, the nightly schedule and a manual run (workflow_dispatch)
#   run every Linux job; the macOS areas (sync, clientmac, perf, universal) are
#   false there because ci-mac.yml runs those jobs, unfiltered, on its own queue
#   (main's Linux checks must not wait for the Mac). clientmac, perf and
#   universal stay as areas for check-areas.mjs (`--files`).
# - The renderer bundle's size budget (ci.yml) runs on main and nightly only;
#   on a pull request the same job builds and checks the preloads (area ui).
# Typecheck and lint are not areas: they run on every non-draft run.
#
# The lists follow what each job's tests load. For the areas with test entry
# points (sync, client, clientmac, perf, ui) that is checked on every run by
# .github/scripts/check-areas.mjs (job "Lint (changed files)"): a file the
# tests import that no list here names fails the check, so a list cannot
# silently fall behind the code. For model (the browser plan model), the same
# script checks that every code file the model cites is in MODEL. Files read at run time (the pre-receive hook
# template, the push checker the hook runs) are named here by hand. A path in
# COMMON (dependencies, the workflow itself) runs every job a pull request may run.
#
# Usage: changed-areas.sh <event-name> <base-ref>
#        changed-areas.sh --files <area>   # tracked files that run <area> (check-areas.mjs)
set -euo pipefail

areas=(sync client clientmac ui perf universal server admin model kit)

COMMON=(
  package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc patches/
  .github/workflows/ci.yml .github/workflows/sync-harness.yml .github/actions/ .github/scripts/changed-areas.sh
)

# Sync harness (4 macOS shards). What client/tests/sync/*.test.ts load, plus
# the hook template and push checker that the harness's bare repositories run.
# client/shared and shared/core are named file by file: most of them (task,
# plugin, minutes settings) never reach sync, and a change there used to run
# all four shards. check-areas.mjs fails when sync starts importing another
# one. Renderer-only changes (client/src/) never run it. (Files imported only
# for types are not followed: they cannot change what the tests run, and
# Typecheck covers them.)
SYNC=(
  client/electron/sync/ client/electron/app-log.ts client/electron/protected-config.ts client/electron/write-guard.ts client/electron/pc-place.ts
  client/shared/auto-sync.ts client/shared/sparse-paths.ts client/shared/temp-save-file.ts client/shared/office-lock-files.ts
  client/shared/skill-leftovers.ts client/shared/skill-shelf.ts client/shared/write-access.ts client/shared/sync-notice-text.ts
  client/shared/large-file-limit.ts client/shared/git-pathspec.ts client/shared/pc-path.ts
  client/tests/sync/ client/tests/sync-harness/ client/tests/fake-git.ts client/tests/fake-program.ts
  client/package.json ':(glob)client/tsconfig*.json'
  server/src/lib/push-check/ server/src/lib/git-exec.ts server/src/lib/git-server/
  server/src/lib/error-log.ts server/src/lib/request-context.ts server/src/lib/request-log.ts
  server/src/templates/ server/package.json server/tsconfig.json
  shared/core/agent-config.ts shared/core/instruction-files.ts shared/core/paths.ts shared/core/permissions.ts
  shared/core/record-types.ts shared/core/records.ts shared/core/reserved-paths.ts shared/core/skill-files.ts
  shared/core/type-rules.ts shared/core/comparisons.ts shared/core/write-access.ts shared/core/yaml-lite.ts
  shared/core/connector-roles.ts shared/core/names.ts shared/core/plugin-step-runs.ts
  shared/core/skill-autorun.ts shared/core/skill-shelf.ts shared/core/secret-patterns.ts
  shared/core/client-version.ts shared/core/push-limits.ts shared/core/local-folders.ts
  shared/core/core-type-extension.ts shared/core/core-types.ts shared/core/approval-machine.ts shared/core/business-days.ts shared/core/type-create.ts shared/core/seen-on-site.ts shared/core/type-waits.ts shared/core/who-subjects.ts
  shared/types/private-folders.ts shared/package.json shared/tsconfig.json
  shared/testing/
  .github/scripts/sync-shard.mjs
  # Not imported by the harness, listed by hand (owner decision 2026-12-23: the one macOS job a pull
  # request runs must run for every change to how a member's files are written): the app's own ways of
  # saving, moving, deleting and restoring files (file operations, their guards, backups, history), and
  # the app's git runner. Path rules (shared/core/paths.ts), sync's git (sync/live-git.ts) and the
  # dependencies (COMMON, client/package.json) are already above.
  client/electron/features/fs/ client/electron/file-guards.ts client/electron/verified-files.ts
  client/electron/company-files/ client/electron/features/backups/ client/electron/features/git-history/
  client/electron/services/app-git.ts
)
# Client node tests on Linux (most of client/tests/*.test.ts and the colocated
# renderer tests). They import server/src/lib (git-server, push-check rules)
# and admin/src/lib/folder-name.ts; manual-pages.test.ts reads manual/, manual-ui-names.test.ts
# also the invitation page (admin/src/app/invite/) for the button names the manual cites.
CLIENT=(
  client/ shared/ server/src/lib/ server/package.json admin/src/lib/
  manual/ admin/src/app/invite/
  .github/scripts/client-tests.mjs
  client/tests/browser-row-words.test.ts
)
# Client tests that stay on macOS (.github/scripts/client-tests.mjs, list
# MACOS) and the two Swift tests: the POSIX spawn wrappers, the recursive
# watcher, the file-system guards that differ on a case- and
# normalization-insensitive volume, the voice helpers, the browser window and the HTML viewer's
# document frame in a real Electron (their harnesses are separate processes, so check-areas
# cannot follow them: listed here).
# ipc-fs.test.ts drives the whole main process through the IPC harness, so
# any client/electron/ change runs it; renderer-only changes do not.
CLIENT_MAC=(
  client/electron/ client/shared/ client/connectors/ client/connector-maps/ client/browser-lines/ client/native/ ':(glob)client/tests/*.swift'
  client/tests/agent-env.test.ts client/tests/commit-message.test.ts client/tests/disk-key.test.ts
  client/tests/host-process.test.ts client/tests/company-watcher.test.ts client/tests/ipc-fs.test.ts client/tests/nested-repos.test.ts
  client/tests/ipc-sign-out-stops-ai.test.ts client/tests/helper-model-spawn.test.ts
  client/tests/permission-mode.test.ts client/tests/program-start-run.test.ts client/tests/sandbox-claude.test.ts client/tests/fake-program.ts
  client/tests/voice-helper.test.ts client/tests/voice-polisher.test.ts client/tests/voice-probe.test.ts
  client/tests/browser-fresh-page-electron.test.ts client/tests/browser-second-window-electron.test.ts client/tests/browser-fill-electron.test.ts
  client/tests/browser-held-window-electron.test.ts client/tests/browser-held-window/
  client/tests/browser-window-electron.test.ts client/tests/browser-list-electron.test.ts client/tests/browser-one-row-electron.test.ts client/tests/browser-reading-electron.test.ts client/tests/browser-sample-through-electron.test.ts client/tests/browser-window-harness/ client/tests/browser-operator.test.ts
  client/tests/browser-after-send-electron.test.ts client/tests/browser-look-electron.test.ts client/tests/browser-held-reads-electron.test.ts
  client/tests/browser-operator-session.test.ts client/tests/browser-write-detach-electron.test.ts client/tests/browser-receive-electron.test.ts client/tests/browser-app-stopped-electron.test.ts client/tests/browser-operator-tools-electron.test.ts client/tests/browser-row-picture-electron.test.ts client/tests/browser-other-site-electron.test.ts client/tests/browser-attach-send-electron.test.ts
  client/tests/browser-hands-electron.test.ts client/tests/browser-hands/ client/tests/browser-watch-electron.test.ts client/tests/browser-filled-picture-electron.test.ts
  client/tests/document-preview-mac.test.ts
  client/tests/doc-frame-electron.test.ts client/tests/doc-frame-harness/
  client/tests/doc-player-electron.test.ts client/tests/doc-player-harness/
  client/tests/cookie-encryption-electron.test.ts client/tests/cookie-encryption-harness/
  client/tests/video-electron.test.ts client/tests/video-electron-harness/ client/tests/fixtures/video/
  client/tests/reply-frame-electron.test.ts client/tests/reply-frame-electron-harness/
  client/tests/frame-leak-electron.test.ts client/tests/frame-leak-harness/
  client/tests/pdf-pages-electron.test.ts client/tests/real-electron.ts client/tests/electron-env.ts
  client/index.html
  client/tests/ipc-harness/ ':(glob)client/tsconfig*.json' client/package.json shared/
  .github/scripts/client-tests.mjs
)
# Renderer UI tests (Playwright) and the renderer build's checks, both on Linux: the screens' code
# (client/src/, the client/shared/ and shared/ it reads: shared parts, the IPC contract under
# client/shared/ipc*), the UI specs and preview pages, the build and Playwright config, the
# dependencies, and the preloads the same build emits (check-preloads.mjs: preload.ts and the area
# files it imports from preload/). The bundle job checks the preloads on a pull request too; its size
# budget runs on main and nightly only (ci.yml).
# tests/manual/: the manual's screenshot scenes, type-checked by the UI job (tsc -p tests/ui).
UI=(
  client/src/ client/shared/ client/tests/ui/ client/tests/manual/ ':(glob)client/tests/*-ui.*'
  client/playwright.config.ts client/vite.config.ts client/tailwind.config.js
  client/postcss.config.js client/index.html ':(glob)client/tsconfig*.json'
  client/package.json client/scripts/check-bundle-size.mjs shared/
  client/electron/features/plugins/screens.ts
  client/electron/preload.ts client/electron/preload/ client/scripts/check-preloads.mjs
)
# Performance baselines (macOS): what client/tests/perf/*.perf.test.ts load
# (the watcher, git search, the chat history store, the file tree, the chat
# window).
PERF=(
  client/tests/perf/ client/electron/app-log.ts client/electron/company-watcher.ts client/electron/git-search.ts
  client/electron/chat-history-store.ts client/electron/chat-history-archive.ts client/electron/features/chat-history/auto-archive.ts client/electron/sync/
  client/shared/agents/ client/shared/chat-history-summary.ts client/shared/consultation-links.ts client/shared/sparse-paths.ts client/shared/git-pathspec.ts client/shared/pc-path.ts client/shared/task-consult.ts
  client/shared/own-words.ts client/shared/relay.ts client/shared/automatic-start.ts
  client/src/features/chat/ client/src/features/files/ client/src/shared/lib/
  ':(glob)client/tsconfig*.json' client/package.json shared/core/paths.ts
  shared/core/instruction-like.ts shared/core/outside-text.ts shared/core/calendar.ts shared/testing/
  client/shared/settle-proposals.ts client/shared/ask-proposals.ts client/shared/nudge-proposals.ts client/shared/nudge-proposal-press.ts client/shared/share-proposals.ts client/shared/ai-asked.ts client/shared/app-card.ts client/shared/acb-tool-displays.ts client/shared/app-instruction.ts
  client/shared/thing-words.ts client/shared/tool-display-text.ts client/shared/reply-answer.ts client/shared/tool-display.ts shared/core/business-days.ts shared/core/core-types.ts
  shared/core/approval-machine.ts
  shared/core/record-types.ts shared/core/type-rules.ts shared/core/comparisons.ts shared/core/records.ts shared/core/yaml-lite.ts shared/core/type-create.ts shared/core/seen-on-site.ts shared/core/type-waits.ts shared/core/who-subjects.ts
)
UNIVERSAL=(client/scripts/universal-git.mjs client/package.json)
# shared/design-tokens/ (the design tokens, their Tailwind bridges and the design lint) is under
# `shared/` in CLIENT (design-lint / design-tokens-bridge tests), UI (the renderer imports the
# token CSS and the app bridge) and ADMIN (globals.css imports the tokens and the admin bridge):
# keep it covered there if those lists ever narrow `shared/`.
# staging/: the staging kit's helpers, tested by server/tests/unit/staging-kit.test.ts.
# runner/: the cloud runner's core and its Cloudflare host (their tests are server/tests/unit/cloud-runner*.test.ts).
# The app's files are what browser-access-app-to-usable.test.ts runs against the real server (the steps of
# 「サイトを使えるようにする」; what those import further runs with main), and run-questions.test.ts and
# ask-person.test.ts (the app's claim and tools of a run that asks a person and goes on with the answer).
SERVER=(
  server/ shared/ runner/ staging/ admin/Dockerfile docker-compose.yml docs/self-hosting/docker-compose.production.yml manual/ manual-admin/
  client/shared/browser-access.ts client/electron/features/browser/access.ts client/electron/features/browser/controller.ts
  client/electron/features/browser/device.ts client/electron/features/notifications/watcher.ts
  client/electron/services/agent-policy-store.ts client/electron/browser-request/pc-first.ts client/electron/browser-request/site-ask-tool.ts
  client/electron/features/ai-turns/claims.ts client/shared/ai-turn-steps/plugin.ts client/shared/ai-turn-steps/goes-on.ts
  client/shared/ai-turn-steps/ask-person.ts client/electron/features/ai-turns/ask-person.ts
  client/electron/records/tools.ts client/electron/records/tool-providers.ts client/electron/records/api.ts client/electron/records/runs.ts
)
# manual-admin/ and the app's screens (client/src, client/shared): admin-guide-pages.test.ts checks the
# administrator guide's pictures and the ［names］ it cites against the admin console and the app.
ADMIN=(admin/ shared/ manual-admin/ client/src/ client/shared/)
# The TLA+ models (model/browser-plan/, agent-browser.md "The plan model"; model/drive-view/, google-drive.md
# "Streaming a picked video"): each model itself and the code it copies by hand. check-areas.mjs fails when a
# model cites a file not listed here (each action names the code it copies), so a change always runs the models.
MODEL=(
  model/browser-plan/ shared/core/browser-plans.ts server/src/services/browser-plans.ts
  client/shared/browser-runner.ts client/electron/features/browser/runner.ts client/electron/features/browser/read-session.ts
  server/src/services/browser-line-steps.ts server/src/services/browser-lines.ts
  client/electron/features/browser/write-line-runner.ts client/shared/browser-line-writes.ts
  server/src/services/browser-frames.ts client/electron/features/browser/frame-writes.ts
  # The write ledger's read-back (LedgerLife.tla, agent-browser.md "The write ledger across requests").
  client/electron/features/browser/work.ts
  # The Drive video viewing model (model/drive-view/, google-drive.md "Streaming a picked video") and what it copies.
  model/drive-view/ shared/core/google-drive.ts server/src/services/google-drive.ts
  server/src/services/google-drive-view.ts server/src/services/google-client.ts
)
# The FDE's plugin kit (plugin-kit/): its own code and sample, the public contracts it imports, and the server's
# bridge gate and shelf reader its contract test runs the fake against (check-areas.mjs follows the imports), and
# the core trees its boundary test reads from disk (no core file may import the kit) — a Linux job of ~2 minutes.
# "Plugin kit" is a required check, so every plugin contract / bridge file (server/src/services/operations/door.ts,
# the app's bridge helpers, host and frame, shared/core/plugin*, shared/types/plugin-bridge.ts) must stay in this
# list: check-areas.mjs fails when one is not, even if no kit test imports it. The test company (src/real/) runs the
# server, the practice HubSpot and the sample connector as they are on disk, so those are listed too.
KIT=(
  plugin-kit/ shared/
  client/shared/ client/electron/ client/src/ client/tests/plugin-demo/ client/tests/site-page.ts
  server/src/ admin/src/ admin/app/
  server/tests/fakes/hubspot/ server/tests/fixtures/plugins/sample-hub/ server/tests/helpers/concerned.ts
  # The tests `check` names for each line that says ACB refuses (plugin-kit/src/step-reach.ts `PROOFS`): their titles are read.
  server/tests/integration/permission-paths.test.ts server/tests/integration/plugin-run-gate.test.ts
  server/tests/integration/plugin-steps.test.ts server/tests/integration/step-job-runs.test.ts
  server/tests/integration/step-event-runs.test.ts server/tests/integration/approvals.test.ts
  server/tests/integration/outbound-mail.test.ts client/tests/ai-turn-unattended.test.ts
  client/tests/plugin-step-turns.test.ts client/tests/job-step-runs.test.ts client/tests/step-deliverable-folder.test.ts
)

pathspecs() {
  case "$1" in
    sync) printf '%s\n' "${SYNC[@]}" ;;
    client) printf '%s\n' "${CLIENT[@]}" ;;
    clientmac) printf '%s\n' "${CLIENT_MAC[@]}" ;;
    ui) printf '%s\n' "${UI[@]}" ;;
    perf) printf '%s\n' "${PERF[@]}" ;;
    universal) printf '%s\n' "${UNIVERSAL[@]}" ;;
    server) printf '%s\n' "${SERVER[@]}" ;;
    admin) printf '%s\n' "${ADMIN[@]}" ;;
    model) printf '%s\n' "${MODEL[@]}" ;;
    kit) printf '%s\n' "${KIT[@]}" ;;
    *) echo "unknown area: $1" >&2; return 2 ;;
  esac
}

# A read loop rather than `mapfile` so the script also runs on macOS's bash 3.2.
specs_of() {
  specs=()
  while IFS= read -r s; do specs+=("$s"); done < <(pathspecs "$1")
}

if [ "${1:-}" = "--files" ]; then
  specs_of "${2:?usage: changed-areas.sh --files <area>}"
  git -c core.quotePath=false ls-files -- "${COMMON[@]}" "${specs[@]}"
  exit 0
fi

event="${1:?usage: changed-areas.sh <event-name> <base-ref>}"
base_ref="${2:-main}"

emit() {
  echo "$1=$2"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "$1=$2" >> "$GITHUB_OUTPUT"; fi
}

if [ "$event" != "pull_request" ] || [ "${PR_DRAFT:-false}" != "true" ]; then emit draft false; fi

if [ "$event" != "pull_request" ]; then
  echo "Event $event: running every Linux job (the macOS ones are ci-mac.yml's)."
  for a in "${areas[@]}"; do
    case "$a" in
      sync|clientmac|perf|universal) emit "$a" false ;;
      *) emit "$a" true ;;
    esac
  done
  exit 0
fi

if [ "${PR_DRAFT:-false}" = "true" ]; then
  echo "Draft pull request: no jobs (they run once it is marked ready for review)."
  emit draft true
  for a in "${areas[@]}"; do emit "$a" false; done
  exit 0
fi

base=$(git merge-base "origin/$base_ref" HEAD)
echo "Changes since $base:"
git -c core.quotePath=false diff --name-only "$base" HEAD | sed 's/^/  /'

for a in "${areas[@]}"; do
  case "$a" in
    # macOS jobs that never run on a pull request (main, nightly and manual runs do).
    clientmac|perf|universal) echo "$a: not on pull requests (main and nightly run it)"; emit "$a" false; continue ;;
  esac
  specs_of "$a"
  # git diff --quiet exits 1 when something under the pathspecs changed.
  if git diff --quiet "$base" HEAD -- "${COMMON[@]}" "${specs[@]}"; then emit "$a" false; else emit "$a" true; fi
done
