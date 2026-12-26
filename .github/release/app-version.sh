#!/usr/bin/env bash
set -euo pipefail
product=$1
requested=$2
run=$3
sha=$4
output=$5
case "$product" in
  desktop|android) ;;
  *) echo 'Unknown app release product' >&2; exit 1 ;;
esac
[[ "$run" =~ ^[0-9]+$ && "$sha" =~ ^[0-9a-f]{40}$ ]]
tag="${requested:-$product-v0.1.$run}"
if ! [[ "$tag" =~ ^$product-v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Expected $product-v1.2.3" >&2
  exit 1
fi
# Never assign a build to an existing Git tag from another commit.
if git show-ref --verify --quiet "refs/tags/$tag"; then
  if [[ "$(git rev-parse --verify "refs/tags/$tag^{commit}")" != "$sha" ]]; then
    echo 'Tag targets a different commit' >&2
    exit 1
  fi
else
  rc=$?
  [[ "$rc" = 1 ]] || exit "$rc"
fi
echo "version=${tag#"$product-v"}" >> "$output"
echo "release=$tag" >> "$output"
