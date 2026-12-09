#!/usr/bin/env bash
# A published release, installed the way the README says: from the public
# install.sh, the signed list and the GitHub Release, nothing local. As root
# on a disposable Debian 12:
#   bash packaging/test-public-install.sh X.Y.Z [FROM]
# With FROM, installs that published release first and then updates to X.Y.Z
# with `claudeweb update --version=X.Y.Z`, the way a server is updated.
set -uo pipefail
VERSION="$1"
FROM="${2:-}"
CANDIDATE="${3:-}"
FIRST="${FROM:-$VERSION}"
URL=https://raw.githubusercontent.com/isAlexYoung/ClaudeWeb/main/install.sh
failures=0
check() { if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; failures=$((failures + 1)); fi; }
cd /root

check_browser_settings() {
  local selected="$1" chromium="$2" token
  token="$(curl -fsS -H 'content-type: application/json' \
    -d "$(jq -cn --arg password "$password" '{password:$password, mode:"takeover"}')" \
    http://127.0.0.1:3001/api/auth/login | jq -er .token)" || return
  curl -fsS -H "Authorization: Bearer $token" http://127.0.0.1:3001/api/browser/settings \
    | jq -e --arg selected "$selected" --argjson chromium "$chromium" \
      '.selected == $selected and .installed.firefox == true and .installed.chromium == $chromium' >/dev/null
}

snapshot_environment() {
  local setting
  for setting in /etc/localtime /etc/timezone /etc/locale.conf /etc/default/locale /etc/locale.gen \
    /etc/claudeweb/firefox-environment.json /etc/claudeweb/firefox-defaults.json \
    /opt/claudeweb/browsers/firefox/claudeweb-environment.cfg; do
    if [[ -f $setting ]]; then sha256sum "$setting"
    else printf 'absent %s\n' "$setting"; fi
  done
  fc-list | LC_ALL=C sort | sha256sum
}

if [[ -n $CANDIDATE ]]; then
  bash /root/cw/install.sh --package="$CANDIDATE" > /tmp/cw-p-install.out 2>&1
  check "the candidate install of $FIRST exits 0" "[[ $? -eq 0 ]]"
else
  # Read the list whole before grepping to avoid closing curl's output pipe early.
  published="$(curl -fsSL https://raw.githubusercontent.com/isAlexYoung/ClaudeWeb/releases/releases.json)"
  if ! grep -q '"channel": "stable"' <<<"$published"; then
    curl -fsSL "$URL" | bash > /tmp/cw-p-default.out 2>&1
    check "without --version the installer refuses: no stable release yet" "grep -q 'no stable release is published yet' /tmp/cw-p-default.out"
  fi
  curl -fsSL "$URL" | bash -s -- --version="$FIRST" > /tmp/cw-p-install.out 2>&1
  check "the public one-line install of $FIRST exits 0" "[[ $? -eq 0 ]]"
fi
check "$FIRST is installed" "[[ \$(cat /opt/claudeweb/current/VERSION) == $FIRST ]]"
check "the service answers" "curl -fsS http://127.0.0.1:3001/api/auth/status >/dev/null"
check "CMCP finds standalone ClaudeWeb" "curl -fsS http://127.0.0.1:3001/api/auth/cmcp | grep -q claudeweb-cmcp"
password="$(claudeweb password)"
check "the login password works" "[[ \$(curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -d \"{\\\"password\\\":\\\"\$password\\\",\\\"mode\\\":\\\"takeover\\\"}\" http://127.0.0.1:3001/api/auth/login) == 200 ]]"
initial_browser=chromium
initial_chromium=true
if [[ -f /opt/claudeweb/current/share/firefox-release ]]; then
  initial_browser=firefox
  initial_chromium=false
  check "a clean installation selects Firefox and installs only Firefox" "check_browser_settings firefox false"
else
  check "the legacy release installed Chromium" "compgen -G '/home/claudeweb/.cache/ms-playwright/chromium-*/chrome-linux*/chrome' >/dev/null"
fi
check "a sudo password was set" "[[ -s /etc/claudeweb/sudo-password ]]"
if ! systemd-detect-virt --container >/dev/null 2>&1; then
  check "swap is active on the VM" "[[ \$(awk '/^SwapTotal:/ {print \$2}' /proc/meminfo) -gt 0 ]]"
fi
if [[ -z $CANDIDATE ]]; then
  check "update --check works against the published list" "claudeweb update --check > /tmp/cw-p-check.out 2>&1"
fi
if [[ -f /opt/claudeweb/current/share/firefox-defaults.json ]]; then
  check "a clean installation enrolls in the native defaults rules" "[[ $(cat /etc/claudeweb/firefox-defaults-managed) == $FIRST ]]"
  if [[ -z $FROM ]]; then
    check "the initial Firefox and VPS rules were applied" "cmp -s /opt/claudeweb/current/share/firefox-defaults.json /etc/claudeweb/firefox-defaults.json"
    if [[ ! -f /etc/claudeweb/firefox-defaults.json ]]; then
      sed -n '/^\[[0-9][0-9]\/.* Installing the browser$/,/^\[[0-9][0-9]\/.* Checking optional ClaudeDesktop installation$/p' \
        /var/log/claudeweb/install.log
    fi
  fi
fi
if [[ -n $FROM ]]; then
  legacy_installation=0
  if [[ ! -f /etc/claudeweb/firefox-defaults-managed ]]; then
    legacy_installation=1
    snapshot_environment > /tmp/cw-p-environment-before
  fi
  claudeweb update --version="$VERSION" > /tmp/cw-p-update.out 2>&1
  check "claudeweb update --version=$VERSION from $FROM exits 0" "[[ $? -eq 0 ]]"
  check "$VERSION is installed after the update" "[[ \$(cat /opt/claudeweb/current/VERSION) == $VERSION ]]"
  check "the service answers after the update" "curl -fsS http://127.0.0.1:3001/api/auth/status >/dev/null"
  check "the login password still works after the update" "[[ \$(curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -d \"{\\\"password\\\":\\\"\$password\\\",\\\"mode\\\":\\\"takeover\\\"}\" http://127.0.0.1:3001/api/auth/login) == 200 ]]"
  if [[ -f /opt/claudeweb/current/share/firefox-release ]]; then
    check "the update installs Firefox and preserves the prior browser" "check_browser_settings $initial_browser $initial_chromium"
  fi
  if (( legacy_installation )); then
    snapshot_environment > /tmp/cw-p-environment-after
    check "the update keeps the legacy timezone, locale, font inventory and Firefox configuration" \
      "[[ ! -e /etc/claudeweb/firefox-defaults-managed ]] && cmp -s /tmp/cw-p-environment-before /tmp/cw-p-environment-after"
  else
    check "the enrolled installation has the applied package rules after updating" \
      "cmp -s /opt/claudeweb/current/share/firefox-defaults.json /etc/claudeweb/firefox-defaults.json"
  fi
  check "$FROM is kept for rollback" "[[ -d /opt/claudeweb/releases/$FROM ]]"
  tail -n 5 /tmp/cw-p-update.out
fi
claudeweb status 2>&1 | head -n 12
echo
if (( failures == 0 )); then echo "ALL PASS"; else echo "$failures FAILED"; fi
exit $(( failures > 0 ))
