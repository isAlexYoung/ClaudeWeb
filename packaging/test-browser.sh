#!/usr/bin/env bash
# End-to-end browser check on disposable Debian 12/13 / Ubuntu 22.04/24.04/26.04 amd64, as root:
#   bash packaging/test-browser.sh /path/to/claudeweb-X.Y.Z-linux-x64.tar.xz
set -uo pipefail
PACKAGE="$1"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
failures=0
check() { if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; failures=$((failures + 1)); fi; }

bash "$REPO/install.sh" --package="$PACKAGE" > /tmp/cw-b-install.out 2>&1
check "installer exits 0" "[[ $? -eq 0 ]]"
check "the installer installed the browser" "grep -q 'Installing the browser' /tmp/cw-b-install.out && ! grep -q 'browser could not be installed' /tmp/cw-b-install.out"
check "Firefox is installed by default" "test -x /opt/claudeweb/browsers/firefox/firefox"
check "Chromium was not installed on the clean server" "! compgen -G '/home/claudeweb/.cache/ms-playwright/chromium-*/chrome-linux*/chrome' >/dev/null"
check "Chinese fonts are installed" "fc-list :lang=zh | grep -qi noto"
password="$(claudeweb password)"
token="$(curl -s -H 'content-type: application/json' -d "{\"password\":\"$password\",\"mode\":\"takeover\"}" http://127.0.0.1:3001/api/auth/login | jq -r .token)"

/opt/claudeweb/current/node/bin/node "$REPO/packaging/test-browser.mjs" "$token" > /tmp/cw-b-node.out 2>&1 &
node_pid=$!
# While the browser is open: it runs as claudeweb with its input method, and the display is private.
for _ in $(seq 1 120); do pgrep -u claudeweb -f '/opt/claudeweb/browsers/.*/firefox' >/dev/null && break; sleep 1; done
sleep 3
check "Firefox runs as claudeweb" "pgrep -u claudeweb -f '/opt/claudeweb/browsers/.*/firefox' >/dev/null"
platform="$(. /etc/os-release; echo "$ID-$VERSION_ID")"
if [[ $platform == ubuntu-24.04 || $platform == ubuntu-26.04 ]] \
  && [[ $(cat /sys/module/apparmor/parameters/enabled 2>/dev/null) == Y ]]; then
  check "Ubuntu keeps its global namespace restriction" "[[ \$(sysctl -n kernel.apparmor_restrict_unprivileged_userns) == 1 ]]"
  check "Firefox has the application-specific AppArmor profile" "grep -q claudeweb-firefox /proc/\$(pgrep -u claudeweb -o -f '/opt/claudeweb/browsers/.*/firefox')/attr/current"
fi
check "nothing of the browser runs as root" "! pgrep -u root -f '[/]opt/claudeweb/browsers/.*/firefox|[X]tigervnc' >/dev/null"
check "the Chinese input method runs" "pgrep -u claudeweb -x fcitx5 >/dev/null"
check "the display listens on no TCP port" "! ss -ltnp | grep -q Xtigervnc"
check "the picture socket is private to claudeweb" "[[ \$(stat -c '%U %a' /home/claudeweb/.cache/claudeweb-browser/vnc.sock) == 'claudeweb 600' ]]"
wait "$node_pid"
node_status=$?
cat /tmp/cw-b-node.out
check "the panel checks pass" "[[ $node_status -eq 0 ]]"
sleep 3
check "no Firefox is left after the panel closed" "! pgrep -u claudeweb -f '/opt/claudeweb/browsers/.*/firefox' >/dev/null"
check "no display is left after the panel closed" "! pgrep -u claudeweb -x Xtigervnc >/dev/null"
check "the service is still running" "systemctl is-active --quiet claudeweb"
if [[ $platform == debian-13 || $platform == ubuntu-24.04 || $platform == ubuntu-26.04 ]]; then
  claudeweb install-browser chromium > /tmp/cw-b-chromium.out 2>&1
  chromium_status=$?
  check "Chromium can still be installed separately" "[[ $chromium_status -eq 0 ]]"
  install -d -m 0755 /var/tmp/claudeweb-ci
  install -m 0644 "$REPO/packaging/test-desktop.mjs" /var/tmp/claudeweb-ci/test-desktop.mjs
  (cd /home/claudeweb && runuser -u claudeweb -- /opt/claudeweb/current/node/bin/node \
    /var/tmp/claudeweb-ci/test-desktop.mjs /opt/claudeweb/current/app) > /tmp/cw-b-desktop.out 2>&1
  desktop_status=$?
  cat /tmp/cw-b-desktop.out
  check "Desktop and browser lifecycle checks pass" "[[ $desktop_status -eq 0 ]]"
fi
journalctl -u claudeweb -n 30 --no-pager > /tmp/cw-b-journal.out 2>&1

echo y | claudeweb uninstall > /dev/null 2>&1
echo
if (( failures == 0 )); then echo "ALL PASS"; else echo "$failures FAILED"; fi
exit $(( failures > 0 ))
