#!/usr/bin/env bash
# Run before installing dependencies or invoking any package build.
set -euo pipefail

case "$1" in
  githits) manifest=package.json; prefix=v ;;
  @githits/mcp) manifest=packages/mcp/package.json; prefix=mcp-v ;;
  *) echo "Unknown release package" >&2; exit 1 ;;
esac

if [[ ${2:-} == --prepare ]]; then
  commit=${3:?Supply the approved merge SHA}
  [[ $commit =~ ^[0-9a-f]{40}$ ]] || { echo "Expected a full merge SHA" >&2; exit 1; }
else
  commit=$(git rev-parse HEAD)
fi
version=$(git show "$commit:$manifest" | jq -er --arg name "$1" 'select(.name == $name) | .version')
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Invalid release version" >&2; exit 1; }
tag="$prefix$version"
if [[ ${2:-} != --prepare ]]; then
  if [[ $GITHUB_REF != "refs/tags/$tag" ]]; then
    echo "Release ref does not match $1. Dispatch from the separately approved ${prefix}X.Y.Z tag." >&2
    exit 1
  fi
  tag_commit=$(git rev-parse --verify "refs/tags/$tag^{commit}")
  if [[ $commit != "$GITHUB_SHA" || $tag_commit != "$commit" ]]; then
    echo "Expected checkout and dispatch SHA to match $tag ($tag_commit)" >&2
    exit 1
  fi
fi

git merge-base --is-ancestor "$commit" refs/remotes/origin/main || {
  echo "$tag is not on main" >&2
  exit 1
}
runs=$(gh api "repos/${GITHUB_REPOSITORY:-githits-com/githits-cli}/actions/workflows/main.yml/runs?branch=main&event=push&head_sha=$commit&status=success")
passed=$(jq -r --arg sha "$commit" 'any(.workflow_runs[]; .head_sha == $sha and .conclusion == "success" and .event == "push" and .head_branch == "main")' <<<"$runs")
if [[ $passed != true ]]; then
  echo "Expected a successful Main push run for $commit" >&2
  exit 1
fi

# Only a confirmed absence on npm permits creating a new immutable tag.
if [[ ${2:-} == --prepare ]]; then
  remote=$(git ls-remote --refs origin "refs/tags/$tag")
  if [[ -n $remote ]]; then
    if [[ ${remote%%[[:space:]]*} == "$commit" ]]; then
      echo "$tag already exists at $commit. Verify it and request publication approval." >&2
    else
      echo "$tag already exists at a different object. Stop and verify its commit." >&2
    fi
    exit 1
  fi
  status=$(curl --max-time 15 -sS -o /dev/null -w '%{http_code}' "https://registry.npmjs.org/${1//\//%2F}/$version")
  if [[ $status != 404 ]]; then
    echo "Cannot create $tag: npm returned $status for $1@$version. Check publication and provenance." >&2
    exit 1
  fi
  echo "$tag"
else
  echo "Verified $tag at $commit"
fi
