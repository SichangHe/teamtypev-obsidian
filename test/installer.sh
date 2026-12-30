#!/bin/sh
# SPDX-FileCopyrightText: 2026 Steven Hé (Sīchàng) <stevensichanghe@gmail.com>
#
# SPDX-License-Identifier: UPL-1.0
#
# What mac-setup/setup.sh downloads must exist with the SHA-256 it names, and be the newest releases.
# installer.sh [SETUP_SH]; `gh` needs a token
set -eu
setup=${1:-mac-setup/setup.sh}
failed=0
sh -n "$setup" || failed=1

pairs=$(tr -d '\\' <"$setup" | tr '\n' ' ' | grep -oE 'fetch +https://[^ ]+ +[0-9a-f]{64}' | awk '{print $2, $3}')
file=$(mktemp)
n=0
while read -r url sum; do
  n=$((n + 1))
  curl -fsSL "$url" -o "$file" || { echo "gone: $url"; failed=1; continue; }
  is=$( (sha256sum "$file" 2>/dev/null || shasum -a 256 "$file") | cut -d' ' -f1)
  [ "$is" = "$sum" ] || { echo "wrong SHA-256 for $url: is $is"; failed=1; }
done <<EOF
$pairs
EOF
rm -f "$file"
[ "$n" = "$(grep -cE '^ *fetch ' "$setup")" ] || { echo "a download in $setup has no address or SHA-256 that this test can read"; failed=1; }

plugin=$(gh release view -R SichangHe/teamtypev-obsidian --json tagName --jq .tagName)
mac=$(gh release list -R SichangHe/TeamTypeV --limit 50 --json tagName,createdAt --jq '[.[] | select(.tagName | startswith("mac-"))] | sort_by(.createdAt) | last.tagName')
for tag in "teamtypev-obsidian/releases/download/$plugin/" "TeamTypeV/releases/download/$mac/"; do
  case $pairs in *"$tag"*) ;; *) echo "$setup does not install the newest: $tag"; failed=1 ;; esac
done
exit $failed
