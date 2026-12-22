#!/usr/bin/env bash
# Re-runs a finished CI or CI (macOS) run whose only problem is that GitHub never gave a
# macOS job a runner (workflow ci-runner-retry.yml).
#
#   RUN_ID=<id> RUN_ATTEMPT=<n> GH_REPO=<owner/repo> [DRY_RUN=1] .github/scripts/retry-unacquired.sh
#
# GitHub's hosted macOS arm64 runners run out of capacity at busy times: such
# a job waits 15–45 minutes, ends "cancelled" without having run a step, and its
# check carries the annotation "The job was not acquired by Runner of type hosted
# even after multiple attempts". The required checks that aggregate the macOS
# jobs ("Client tests (macOS)", "Sync harness (macOS)") then fail with no test
# having run (2026-12-22: 12 PR runs, every one passing once re-run by hand).
#
# Re-runs the run's failed and cancelled jobs (gh run rerun --failed: what was
# done by hand) only when all of these hold, else does nothing:
#   - fewer than 3 attempts so far (at most 2 automatic re-runs);
#   - the run is still the newest CI run of its branch and event (re-running an
#     older one would cancel the newer run through the concurrency group);
#   - at least one job ended without a runner, with that annotation;
#   - every other failed or cancelled job is an aggregate check listed in
#     AGGREGATES (a real test failure, a timeout or a superseded run is left to
#     a person: re-running it would spend minutes and hide flaky tests).
set -euo pipefail

: "${RUN_ID:?}" "${RUN_ATTEMPT:?}" "${GH_REPO:?}"
MAX_ATTEMPTS=3
NOT_ACQUIRED='was not acquired by Runner'
# The ubuntu jobs that only report on other jobs, the macOS ones among them (ci.yml: test-client,
# sync-harness, test-server, merge-gate; ci-mac.yml: mac-gate): each fails when a macOS job it waits for got no
# runner. Another job that really failed is not listed here, so it still stops the re-run.
AGGREGATES='["Client tests (macOS)","Sync harness (macOS)","Merge gate (Linux)","Mac gate (macOS)","Server tests"]'

if [ "$RUN_ATTEMPT" -ge "$MAX_ATTEMPTS" ]; then
  echo "Attempt $RUN_ATTEMPT: no more automatic re-runs."; exit 0
fi

run=$(gh api "repos/$GH_REPO/actions/runs/$RUN_ID")
workflow_id=$(jq -r '.workflow_id' <<<"$run")
branch=$(jq -r '.head_branch' <<<"$run")
event=$(jq -r '.event' <<<"$run")
newest=$(gh api -X GET "repos/$GH_REPO/actions/workflows/$workflow_id/runs" \
  -f branch="$branch" -f event="$event" -f per_page=1 --jq '.workflow_runs[0].id')
if [ "$newest" != "$RUN_ID" ]; then
  echo "A newer run ($newest) exists for this branch: not re-running."; exit 0
fi

jobs=$(gh api --paginate "repos/$GH_REPO/actions/runs/$RUN_ID/attempts/$RUN_ATTEMPT/jobs?per_page=100" --jq '.jobs[]' | jq -s .)

# Cancelled before any runner took them: the candidates for "not acquired".
# Their annotations live on each job's check run (check_run_url, an API URL).
unassigned=$(jq -r '.[] | select(.conclusion == "cancelled" and ((.runner_id // 0) == 0)) | .check_run_url | sub("^https://[^/]+/"; "")' <<<"$jobs")
not_acquired=0
for check_run in $unassigned; do
  if gh api "$check_run/annotations" --jq '.[].message' | grep -F "$NOT_ACQUIRED" >/dev/null; then
    not_acquired=$((not_acquired + 1))
  else
    echo "${check_run##*/} was cancelled for another reason: not re-running."; exit 0
  fi
done
if [ "$not_acquired" -eq 0 ]; then
  echo "No job was left without a runner: nothing to do."; exit 0
fi

others=$(jq -r --argjson agg "$AGGREGATES" '.[]
  | select(.conclusion != null and .conclusion != "success" and .conclusion != "skipped" and .conclusion != "neutral")
  | select(.conclusion != "cancelled" or ((.runner_id // 0) != 0))
  | select(.name as $n | $agg | index($n) | not)
  | "\(.name): \(.conclusion)"' <<<"$jobs")
if [ -n "$others" ]; then
  echo "Other jobs did not pass, so this is left to a person:"; echo "$others"; exit 0
fi

echo "$not_acquired job(s) never got a macOS runner: re-running the failed and cancelled jobs."
if [ -n "${DRY_RUN:-}" ]; then echo "(dry run)"; exit 0; fi
gh run rerun "$RUN_ID" --failed
