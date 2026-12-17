#!/usr/bin/env bash
# Offline fixtures exercise the same encryption, release ordering and socket
# paths as the installed updater. No units, installed releases or real keys.
set -euo pipefail
cd "$(dirname "$0")/.."
sandbox=$(mktemp -d)
trap 'rm -rf "$sandbox"' EXIT
key=$(printf '7%.0s' {1..48})
printf '%s\n' "$key" > "$sandbox/key"
for n in 2 10; do
  name="claudeweb-2.5.0-preview.$n-linux-x64.tar.xz"
  printf 'fixture %s\n' "$n" > "$sandbox/$name"
  python3 packaging/release-list.py preview --list "$sandbox" --package "$sandbox/$name" \
    --key-file "$sandbox/key" --url "https://example.invalid/$name.enc"
done
plain="$sandbox/claudeweb-2.5.0-preview.10-linux-x64.tar.xz"
echo stable > "$sandbox/claudeweb-2.5.0-linux-x64.tar.xz"
python3 packaging/release-list.py add --list "$sandbox" --package "$sandbox/claudeweb-2.5.0-linux-x64.tar.xz" --channel stable --url https://example.invalid/stable
source packaging/platform.sh
entry=$(jq -c '.previews[1]' "$sandbox/releases.json")
if cw_preview_matches "$entry" "${key//7/6}"; then exit 1; fi
cw_decrypt_preview "$entry" "$plain.enc" "$sandbox/result" "$key"
cmp "$plain" "$sandbox/result"
if cw_decrypt_preview "$(jq -c '.previews[0]' "$sandbox/releases.json")" "$plain.enc" "$sandbox/wrong" "$key"; then exit 1; fi
if grep -q "$key" "$sandbox/releases.json"; then exit 1; fi

# Source only functions and redirect root-owned paths into a private directory.
sed -e '/^# ---* main$/,$d' -e "s|/run/claudeweb-|$sandbox/claudeweb-|g;s|/var/lib/claudeweb-update|$sandbox/update|g" \
  packaging/claudeweb > "$sandbox/functions"
source "$sandbox/functions"
[[ $(newer_releases "$sandbox/releases.json" 2.5.0-preview.2 preview | jq -r '.[0].version') == 2.5.0-preview.10 ]]
[[ $(newer_releases "$sandbox/releases.json" 2.5.0-preview.10 stable | jq -r '.[0].version') == 2.5.0 ]]
[[ $(newer_releases "$sandbox/releases.json" 2.5.0 preview) == '[]' ]]
[[ $(newer_releases "$sandbox/releases.json" 2.5.1 stable) == '[]' ]]
if [[ $EUID == 0 ]]; then
  installed_version() { echo 2.4.14; }
  fetch_release_list() { cp "$sandbox/releases.json" "$1/"; }
  systemd-run() {
    [[ "$*" != *"$key"* ]] || return 1
    local name="${!#}"
    [[ $(cat "$sandbox/claudeweb-preview/${name#*=}") == "$key" ]] || return 1
  }
  check=$(cmd_serve_update <<<'{"op":"check"}')
  jq -e '.newer[0].version=="2.5.0" and .previews[0].version=="2.5.0-preview.10" and (.previews[0]|has("package")|not)' <<<"$check"
  request='{"op":"update","version":"2.5.0-preview.10"}'
  denied=$(cmd_serve_update <<<"$request")
  jq -e '.error=="CLAUDEWEB_PREVIEW_KEY_INVALID"' <<<"$denied"
  allowed=$(cmd_serve_update <<<"$(jq -c --arg k "$key" '.previewKey=$k' <<<"$request")")
  jq -e '.ok' <<<"$allowed"
  if grep -q "$key" "$STATUS_FILE"; then exit 1; fi
fi
echo 'preview checks passed'
