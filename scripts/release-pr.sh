#!/usr/bin/env bash
set -euo pipefail

fail() { echo "::error::$*" >&2; exit 1; }
summary() { echo "$*" | tee -a "$GITHUB_STEP_SUMMARY"; }

[[ -n ${GH_TOKEN:-} ]] || fail "Configure TREK_RELEASE_TOKEN in Actions secrets."
[[ $HAS_SIGNING_KEY == true ]] || fail "Configure TREK_SIGNING_KEY before creating a release PR."
[[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "Invalid version."
tag="v$VERSION"
branch="release/$tag"
repo=$GITHUB_REPOSITORY

git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
gh auth setup-git --hostname github.com

[[ $(git rev-parse HEAD) == "$(git rev-parse origin/main)" ]] || fail "Run from the latest main."
open=$(gh pr list --repo "$repo" --base main --state open --json headRefName,isCrossRepository,url \
  --jq '.[] | select(.isCrossRepository == false and (.headRefName | startswith("release/v"))) | .url')
[[ -z $open ]] || fail "A release PR is already open. Check $open"
git add -- README.md README.zh-CN.md package.json trek-plugin.json
title="chore(release): bump version to $VERSION"
git commit -m "$title"
node scripts/release-version.mjs verify "$branch"
# A failed PR creation may have left the branch on GitHub. Never force-push it.
if git show-ref --verify --quiet "refs/remotes/origin/$branch"; then
  git diff --quiet HEAD "origin/$branch" || fail "$branch already exists with different files."
else
  git push origin "HEAD:refs/heads/$branch"
fi
url=$(gh pr create --repo "$repo" --base main --head "$branch" --title "$title" \
  --body "Merge to publish $tag, sign plugin.zip and submit the TREK-Plugins update.")
summary "Version PR: $url"
