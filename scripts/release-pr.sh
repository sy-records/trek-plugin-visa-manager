#!/usr/bin/env bash
set -euo pipefail

fail() { echo "::error::$*" >&2; exit 1; }
summary() { echo "Version PR: $1" | tee -a "$GITHUB_STEP_SUMMARY"; }

[[ -n ${GH_TOKEN:-} ]] || fail "Configure TREK_RELEASE_TOKEN in Actions secrets."
[[ ${HAS_SIGNING_KEY:-} == true ]] || fail "Configure TREK_SIGNING_KEY before creating a release PR."
[[ ${VERSION:-} =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "Invalid version."
tag="v$VERSION"
branch="release/$tag"
repo=$GITHUB_REPOSITORY
title="chore(release): bump version to $VERSION"

# Keep Git credentials and author settings local to this run.
remote_git() {
  git -c credential.https://github.com.helper= \
      -c 'credential.https://github.com.helper=!gh auth git-credential' "$@"
}

# The checkout can become stale while tests run or when retrying an older run.
remote_git fetch --quiet --prune --tags origin '+refs/heads/*:refs/remotes/origin/*'
[[ $(git rev-parse HEAD) == "$(git rev-parse origin/main)" ]] || fail "Run from the latest main."
if git show-ref --verify --quiet "refs/tags/$tag"; then
  fail "$tag already exists. Choose a newer version."
fi

open=$(gh api --paginate "repos/$repo/pulls?state=open&base=main&per_page=100" \
  --jq '.[] | select(.head.repo.full_name == .base.repo.full_name and (.head.ref | startswith("release/v"))) | [.head.ref, .html_url] | @tsv')
existing_url=
while IFS=$'\t' read -r head url; do
  [[ -n $head ]] || continue
  [[ $head == "$branch" ]] || fail "A release PR is already open. Check $url"
  existing_url=$url
done <<< "$open"

git add -- README.md README.zh-CN.md package.json trek-plugin.json
git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  commit -m "$title"
node scripts/release-version.mjs verify "$branch"

# Reuse a matching branch if a previous run stopped between push and PR creation.
if git show-ref --verify --quiet "refs/remotes/origin/$branch"; then
  git diff --quiet HEAD "origin/$branch" || fail "$branch already exists with different files."
  [[ $(git rev-parse "origin/$branch^") == "$(git rev-parse origin/main)" ]] ||
    fail "$branch is based on another commit. Review the branch before retrying."
  if [[ -n $existing_url ]]; then
    summary "$existing_url"
    exit 0
  fi
else
  [[ -z $existing_url ]] || fail "Missing branch for $existing_url. Review the PR before retrying."
  remote_git push origin "HEAD:refs/heads/$branch"
fi

url=$(gh pr create --repo "$repo" --base main --head "$branch" --title "$title" \
  --body "Merge to publish $tag, sign plugin.zip and submit the TREK-Plugins update.")
summary "$url"
