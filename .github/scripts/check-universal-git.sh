#!/usr/bin/env bash
# Checks the merged universal git (client/scripts/universal-git.mjs --out <dir>): every Mach-O file has both slices,
# and each slice this Mac can run runs. Used by ci-mac.yml and, on an Apple Silicon Mac, by hand before a release.
#
#   check-universal-git.sh <dir>
#
# An Intel Mac cannot run the arm64 slice at all (Rosetta only goes the other way). It is then NOT run, and this says
# so: `arm64=not-run`, which the Mac gate turns into a warning on the run. It never says it passed.
set -euo pipefail

DIR="${1:?usage: check-universal-git.sh <dir of the merged git>}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

node "$HERE/../../client/scripts/universal-git.mjs" --verify "$DIR"

export GIT_EXEC_PATH="$DIR/libexec/git-core" GIT_CONFIG_NOSYSTEM=1
run_slice() {
  echo "== $1"
  arch -"$1" "$DIR/bin/git" --version
  arch -"$1" "$DIR/bin/git" lfs version
  # git-remote-https is a child of git: it must run in the same slice.
  arch -"$1" "$DIR/bin/git" -c protocol.version=2 ls-remote https://github.com/git/git HEAD
}

# hw.optional.arm64 is the machine's own answer; `uname -m` says x86_64 in a shell under Rosetta.
if [ "$(sysctl -in hw.optional.arm64)" = 1 ]; then
  if ! arch -x86_64 /usr/bin/true 2>/dev/null; then
    [ -n "${CI:-}" ] || { echo "Rosetta is not installed, so the x86_64 slice cannot run here." >&2; exit 1; }
    sudo softwareupdate --install-rosetta --agree-to-license
  fi
  run_slice arm64
  arm64=ran
else
  arm64=not-run
fi
run_slice x86_64
arch -x86_64 "$DIR/bin/git" lfs version | grep -q 'darwin amd64'

echo "arm64 slice: $arm64"
if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "arm64=$arm64" >> "$GITHUB_OUTPUT"; fi
