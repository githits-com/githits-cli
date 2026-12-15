#!/usr/bin/env bash
# Run before installing dependencies or invoking any package build.
set -euo pipefail

case "$1" in
  githits) manifest=package.json; prefix=v ;;
  @githits/mcp) manifest=packages/mcp/package.json; prefix=mcp-v ;;
  *) echo "Unknown release package" >&2; exit 1 ;;
esac

version=$(jq -er --arg name "$1" 'select(.name == $name) | .version' "$manifest")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Invalid release version" >&2; exit 1; }
tag="$prefix$version"
if [[ $GITHUB_REF != "refs/tags/$tag" ]]; then
  echo "Dispatch from $tag for $1@$version" >&2
  exit 1
fi
commit=$(git rev-parse HEAD)
tag_commit=$(git rev-parse --verify "refs/tags/$tag^{commit}")
if [[ $commit != "$GITHUB_SHA" || $tag_commit != "$commit" ]]; then
  echo "Expected checkout and dispatch SHA to match $tag ($tag_commit)" >&2
  exit 1
fi

git merge-base --is-ancestor "$commit" refs/remotes/origin/main || {
  echo "$tag is not on main" >&2
  exit 1
}
gh api "repos/$GITHUB_REPOSITORY/actions/workflows/main.yml/runs?branch=main&event=push&head_sha=$commit&status=success" |
  jq -e --arg sha "$commit" 'any(.workflow_runs[]; .head_sha == $sha and .conclusion == "success" and .event == "push" and .head_branch == "main")' >/dev/null || {
    echo "Expected a successful Main push run for $commit" >&2
    exit 1
  }

echo "Verified $tag at $commit"
