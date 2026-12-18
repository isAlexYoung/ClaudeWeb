#!/usr/bin/env bash
# ClaudeWeb installer. Run as root on Debian 12 / Ubuntu 22.04 LTS (amd64):
#   bash <(curl -fsSL https://raw.githubusercontent.com/isAlexYoung/ClaudeWeb/main/install.sh)
# Options:
#   --version=X.Y.Z[-preview.N]   install that release (default: the latest stable one)
#   --package=FILE    install from a local release package instead of downloading
#   --desktop         also install the official ClaudeDesktop application
# The release list is verified with the minisign key below before anything
# from it is used.
# Running it again repairs an installation of the same version and never
# replaces the login password or user data.
set -euo pipefail

readonly OPT_DIR=/opt/claudeweb
readonly RELEASES="$OPT_DIR/releases"
readonly CURRENT="$OPT_DIR/current"
readonly ETC_DIR=/etc/claudeweb
readonly ENV_FILE="$ETC_DIR/claudeweb.env"
readonly INSTALL_RECORD="$ETC_DIR/install.json"
readonly DATA_DIR=/var/lib/claudeweb
readonly LOG_DIR=/var/log/claudeweb
readonly INSTALL_LOG="$LOG_DIR/install.log"
readonly SERVICE=claudeweb.service
readonly UNIT_FILE=/etc/systemd/system/claudeweb.service
readonly SERVICE_USER=claudeweb
readonly SERVICE_HOME=/home/claudeweb
readonly PORT=3001
readonly IPV6_SYSCTL=/etc/sysctl.d/90-claudeweb-disable-ipv6.conf
readonly MIN_MEMORY_MIB=1800   # a "2 GB" VPS reports a little less than 2048 MiB
readonly MIN_CPUS=2
readonly UPDATE_CONF="$ETC_DIR/update.conf"
readonly DEFAULT_RELEASES_URL=https://raw.githubusercontent.com/isAlexYoung/ClaudeWeb/releases
# The only key release lists are trusted under (minisign, key id 8D95EBD30103FEDD).
readonly RELEASE_PUBKEY=RWTd/gMB0+uVjUjFTKV/03UUGdQIoF+X+FIvGW8kdn9eDoqh3M2JMG39
# Where the signed list lives; overridable for testing with a mirror.
readonly RELEASES_URL="${CLAUDEWEB_RELEASES_URL:-$DEFAULT_RELEASES_URL}"

# BEGIN GENERATED PLATFORM RULES (packaging/platform.sh)
# Shared installer/management platform rules. Embedded by sync-platform.py so
# the public one-line installer never sources another unverified download.
cw_platform_select() {
  CW_PLATFORM=""
  CW_BASE_PACKAGES=(ca-certificates curl git tar xz-utils procps util-linux iproute2 less jq sudo python3 openssl poppler-utils)
  CW_GUI_PACKAGES=(tigervnc-standalone-server openbox xauth x11-utils xdotool xclip
    xfonts-base fonts-dejavu-core fonts-noto-cjk dbus dbus-x11 fcitx5
    fcitx5-chinese-addons fcitx5-frontend-gtk3 fcitx5-frontend-qt5)
  CW_DESKTOP_PACKAGES=(gnupg gnome-keyring libsecret-1-0)
  CW_FIREFOX_PACKAGES=(libgtk-3-0 libasound2 libdbus-glib-1-2 libpci3)
  [[ $3 == x86_64 ]] || { echo "only amd64 (x86_64) is supported (found $3)" >&2; return 1; }
  case "$1:$2" in
    debian:12) CW_PLATFORM=debian-12; CW_BASE_PACKAGES+=(minisign) ;;
    debian:13)
      CW_PLATFORM=debian-13
      CW_BASE_PACKAGES+=(minisign)
      CW_GUI_PACKAGES+=(libasound2t64) ;;
    ubuntu:22.04) CW_PLATFORM=ubuntu-22.04 ;;
    ubuntu:24.04|ubuntu:26.04)
      CW_PLATFORM=ubuntu-$2
      CW_BASE_PACKAGES+=(minisign)
      CW_GUI_PACKAGES+=(apparmor libasound2t64) ;;
    *) echo "only Debian 12/13 and Ubuntu 22.04/24.04/26.04 LTS are enabled (found ${1:-unknown} ${2:-unknown})" >&2; return 1 ;;
  esac
  case "$CW_PLATFORM" in
    debian-13|ubuntu-24.04|ubuntu-26.04)
      CW_FIREFOX_PACKAGES=(libgtk-3-0t64 libasound2t64 libdbus-glib-1-2 libpci3) ;;
  esac
}

cw_platform_detect() {
  local release_file="${1:-/etc/os-release}" os_id os_version
  [[ -r $release_file ]] || { echo "cannot read $release_file" >&2; return 1; }
  # Keep VERSION, ID and other os-release variables out of the caller's scope.
  os_id="$(. "$release_file"; printf '%s' "${ID:-}")"
  os_version="$(. "$release_file"; printf '%s' "${VERSION_ID:-}")"
  cw_platform_select "$os_id" "$os_version" "$(uname -m)"
}

cw_prepare_apt() {
  apt-get -o DPkg::Lock::Timeout=180 update -q || return
  if [[ $CW_PLATFORM == ubuntu-* ]] && ! LC_ALL=C apt-cache policy tigervnc-standalone-server \
    | awk '$1 == "Candidate:" && $2 != "(none)" { found=1 } END { exit !found }'; then
    # Respect the server's selected mirrors and signing keys. The distro tool
    # adds Universe to its configured sources; do not replace sources.list.
    apt-get -o DPkg::Lock::Timeout=180 install -y -q --no-install-recommends software-properties-common || return
    add-apt-repository -y universe || return
    apt-get -o DPkg::Lock::Timeout=180 update -q || return
  fi
}

# Ubuntu 24.04/26.04 restrict unprivileged user namespaces. Keep that restriction
# globally; grant only the bundled browser executables user namespace permission.
# Official Desktop manages its own profile; a duplicate attachment breaks it.
cw_graphical_apparmor_profile() {
  if [[ ${1:-chromium} == firefox ]]; then
    cat <<'EOF'
# Managed by ClaudeWeb: graphical user namespaces (schema 1).
abi <abi/4.0>,
include <tunables/global>

profile claudeweb-firefox /opt/claudeweb/browsers/{firefox,firefox-[0-9]*}/firefox{,-bin} flags=(unconfined) {
  userns,
}

EOF
    return
  fi
  cat <<'EOF'
# Managed by ClaudeWeb: graphical user namespaces (schema 1).
abi <abi/4.0>,
include <tunables/global>

profile claudeweb-playwright /home/claudeweb/.cache/ms-playwright/chromium-[0-9]*/chrome-linux{,64}/chrome flags=(unconfined) {
  userns,
}

EOF
}

cw_configure_graphical_sandbox() (
  [[ $CW_PLATFORM == ubuntu-24.04 || $CW_PLATFORM == ubuntu-26.04 ]] || exit 0
  # Containers/custom kernels may not enable AppArmor. Do not change the host's
  # policy or attempt to mount securityfs on their behalf.
  [[ -r /sys/module/apparmor/parameters/enabled ]] \
    && [[ $(cat /sys/module/apparmor/parameters/enabled) == Y ]] || exit 0
  command -v apparmor_parser >/dev/null || { echo 'AppArmor parser is missing; repair graphical dependencies' >&2; exit 1; }
  local engine=${1:-chromium} profile=/etc/apparmor.d/claudeweb-graphical work
  # Legacy updater versions rewrite the Chromium profile during the update.
  [[ $engine != firefox ]] || profile=/etc/apparmor.d/claudeweb-firefox
  [[ ! -L $profile && ( ! -e $profile || -f $profile ) ]] \
    || { echo "refusing unsafe AppArmor profile: $profile" >&2; exit 1; }
  if [[ -f $profile ]] && ! grep -qxF '# Managed by ClaudeWeb: graphical user namespaces (schema 1).' "$profile"; then
    echo "existing $profile is not managed by ClaudeWeb; review it before retrying" >&2; exit 1
  fi
  work="$(mktemp)" || exit
  trap 'rm -f -- "$work"' EXIT
  cw_graphical_apparmor_profile "$engine" > "$work" || exit
  apparmor_parser -Q -T "$work" || exit
  apparmor_parser -r -T "$work" || { echo 'could not load ClaudeWeb AppArmor profiles; global restrictions were kept' >&2; exit 1; }
  install -d -m 0755 /etc/apparmor.d || exit
  install -m 0644 -o root -g root "$work" "$profile" || exit
)

cw_remove_graphical_sandbox() {
  local profile=/etc/apparmor.d/claudeweb-graphical
  [[ ${1:-chromium} != firefox ]] || profile=/etc/apparmor.d/claudeweb-firefox
  [[ -f $profile && ! -L $profile ]] || return 0
  grep -qxF '# Managed by ClaudeWeb: graphical user namespaces (schema 1).' "$profile" || return 0
  if [[ -r /sys/module/apparmor/parameters/enabled ]] \
    && [[ $(cat /sys/module/apparmor/parameters/enabled) == Y ]]; then
    command -v apparmor_parser >/dev/null && apparmor_parser -R "$profile" || return
  fi
  rm -f -- "$profile"
}

cw_minisign() {
  # The root update socket deliberately has a small PATH. Resolve the pinned
  # Jammy bootstrap without expanding that service's executable search path.
  if [[ -x /usr/bin/minisign ]]; then /usr/bin/minisign "$@";
  elif [[ -x /usr/local/bin/minisign ]]; then /usr/local/bin/minisign "$@";
  else echo 'minisign is missing; repair the ClaudeWeb installation' >&2; return 1; fi
}

cw_ensure_minisign() (
  cw_minisign -v >/dev/null 2>&1 && exit 0
  [[ $CW_PLATFORM == ubuntu-22.04 ]] || { echo 'minisign was not installed by APT' >&2; exit 1; }
  # Ubuntu 22.04 has no minisign executable in its archive. Pin the upstream
  # static release and digest here, before trusting any ClaudeWeb release list.
  local work destination=/usr/local/bin/minisign
  work="$(mktemp -d)" || exit
  trap 'rm -rf -- "$work"' EXIT
  curl -fsSL --retry 3 -o "$work/minisign.tar.gz" \
    https://github.com/jedisct1/minisign/releases/download/0.12/minisign-0.12-linux.tar.gz || exit
  printf '%s  %s\n' 9a599b48ba6eb7b1e80f12f36b94ceca7c00b7a5173c95c3efc88d9822957e73 "$work/minisign.tar.gz" \
    | sha256sum -c --status || { echo 'minisign bootstrap checksum mismatch; nothing was installed' >&2; exit 1; }
  tar -xzf "$work/minisign.tar.gz" -C "$work" minisign-linux/x86_64/minisign || exit
  [[ ! -e $destination && ! -L $destination ]] || { echo "refusing to replace $destination" >&2; exit 1; }
  install -d -m 0755 /usr/local/bin || exit
  install -m 0755 -o root -g root "$work/minisign-linux/x86_64/minisign" "$destination" || exit
  "$destination" -v
)

cw_install_dependencies() {
  local mode=$1
  cw_platform_detect || return
  export DEBIAN_FRONTEND=noninteractive
  cw_prepare_apt || return
  case "$mode" in
    base-gui)
      apt-get -o DPkg::Lock::Timeout=180 install -y -q --no-install-recommends "${CW_BASE_PACKAGES[@]}" "${CW_GUI_PACKAGES[@]}" || return
      cw_ensure_minisign || return ;;
    gui)
      apt-get -o DPkg::Lock::Timeout=180 install -y -q --no-install-recommends "${CW_GUI_PACKAGES[@]}" || return ;;
    firefox)
      apt-get -o DPkg::Lock::Timeout=180 install -y -q --no-install-recommends "${CW_GUI_PACKAGES[@]}" "${CW_FIREFOX_PACKAGES[@]}" || return ;;
    desktop)
      apt-get -o DPkg::Lock::Timeout=180 install -y -q --no-install-recommends ca-certificates curl "${CW_GUI_PACKAGES[@]}" "${CW_DESKTOP_PACKAGES[@]}" || return ;;
    *) echo "unknown dependency group: $mode" >&2; return 1 ;;
  esac
}

cw_check_release_platform() {
  local release=$1
  jq -e --arg platform "$CW_PLATFORM" '
    if has("platforms") then
      (.platforms | type == "array") and (.platforms | index($platform) != null)
    else
      .os == "debian-12" and $platform == "debian-12"
    end' "$release/release.json" >/dev/null \
    || { echo "this release package does not target $CW_PLATFORM; use a compatible ClaudeWeb package" >&2; return 1; }
  if [[ -f $release/share/check-runtime.cjs ]]; then
    "$release/node/bin/node" "$release/share/check-runtime.cjs" "$release/app" || return
  fi
}

# Preview packages are encrypted separately from stable archives. Both hashes
# and the key verifier are authenticated by the signed release catalogue.
cw_preview_matches() {
  [[ $2 =~ ^[0-9]{48}$ && $(printf 'claudeweb-preview-v1:%s' "$2" | sha256sum | cut -d' ' -f1) == "$(jq -r .package.key_id <<<"$1")" ]]
}

cw_prompt_preview() {
  local key
  printf 'ClaudeWeb %s · Preview / 预览版\n' "$1" >&2
  if ! IFS= read -r -s -p 'Preview key / 请输入预览密钥: ' key </dev/tty; then
    echo 'A terminal is required for the preview key.' >&2
    return 1
  fi
  echo >&2
  printf '%s' "$key"
}

cw_decrypt_preview() {
  local entry=$1 archive=$2 decrypted=$3 key=$4
  cw_preview_matches "$entry" "$key" || return 1
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 -pass stdin \
    -in "$archive" -out "$decrypted" <<<"$key" 2>/dev/null || return 1
  [[ $(sha256sum "$decrypted" | cut -d' ' -f1) == "$(jq -r .package.plain_sha256 <<<"$entry")" ]]
}
# END GENERATED PLATFORM RULES

VERSION=""
PACKAGE=""
INSTALL_DESKTOP=0
STAGE="starting"
WORK=""

REPORTED=0
LOGGING=0
STEP_NUMBER=0
readonly STEP_TOTAL=15
# After logging starts, normal command output stays in the private log. Only
# these installer summaries and explicitly interactive output also reach fd 3.
say() {
  printf '%s\n' "$*"
  if (( LOGGING )); then printf '%s\n' "$*" >&3; fi
}
step() {
  STAGE="$1"
  STEP_NUMBER=$((STEP_NUMBER + 1))
  say "$(printf '[%02d/%02d] %s' "$STEP_NUMBER" "$STEP_TOTAL" "$STAGE")"
}
warn() { say "[!] $*"; }
fail() { say "" >&2; say "ClaudeWeb installation stopped: $*" >&2; REPORTED=1; exit 1; }
start_logging() {
  mkdir -p "$LOG_DIR"
  chmod 0750 "$LOG_DIR"
  touch "$INSTALL_LOG"
  chmod 0600 "$INSTALL_LOG"
  exec 3>&1
  exec >>"$INSTALL_LOG" 2>&1
  LOGGING=1
}
# Keep ANSI colors on the interactive terminal; the installation log stays plain text.
banner_line() {
  printf '%s\n' "$1"
  if (( LOGGING )); then
    if [[ -t 3 && ${TERM:-} != dumb ]]; then
      printf '\033[38;2;%sm%s\033[0m\n' "$2" "$1" >&3
    else
      printf '%s\n' "$1" >&3
    fi
  fi
}
print_welcome() {
  local term_columns="${COLUMNS:-80}" terminal_size line_number=0 color
  if [[ -t 3 ]]; then
    terminal_size="$(stty size 2>/dev/null <&3 || true)"
    if [[ $terminal_size =~ ^[0-9]+\ ([0-9]+)$ ]] && (( 10#${BASH_REMATCH[1]} > 0 )); then
      term_columns="${BASH_REMATCH[1]}"
    fi
  fi
  say ""
  if [[ $term_columns =~ ^[0-9]+$ ]] && (( 10#$term_columns < 72 )); then
    say "welcome to"
    banner_line "CLAUDEWEB" '224;176;157'
  else
    say "                            welcome to"
    say ""
    while IFS= read -r line; do
      line_number=$((line_number + 1))
      color='255;255;255'
      if (( line_number <= 3 )); then color='224;176;157'; fi
      banner_line "$line" "$color"
    done <<'BANNER'
   ____ _        _    _   _ ____  _______        _______ ____
  / ___| |      / \  | | | |  _ \| ____\ \      / / ____| __ )
 | |   | |     / _ \ | | | | | | |  _|  \ \ /\ / /|  _| |  _ \
 | |___| |___ / ___ \| |_| | |_| | |___  \ V  V / | |___| |_) |
  \____|_____/_/   \_\\___/|____/|_____|  \_/\_/  |_____|____/
BANNER
  fi
  say ""
}
# One exit handler for every way out, including errors `set -e` and `set -u` stop at.
on_exit() {
  local status=$?
  if [[ -n $WORK ]]; then rm -rf "$WORK" || true; fi
  if (( status != 0 && LOGGING )); then
    printf '\nRecent installation output:\n' >&3
    tail -n 8 "$INSTALL_LOG" >&3 || true
  fi
  if (( status != 0 && REPORTED == 0 )); then
    say "" >&2
    say "ClaudeWeb installation failed during: $STAGE (exit $status)." >&2
  fi
  if (( status != 0 && LOGGING )); then
    say "Details are in $INSTALL_LOG. Fix the problem and run the installer again; it continues safely." >&2
  fi
}
trap on_exit EXIT

bind_domain=0
zone_name=""
while (( $# )); do
  argument=$1
  shift
  case "$argument" in
    --domain|--domain-stdin)
      (( ! bind_domain )) || fail "duplicate domain options"
      bind_domain=1
      if [[ $argument == --domain ]]; then
        (( $# >= 3 )) || fail "expected --domain ZONE_ID ACCOUNT_ID API_TOKEN"
        zone_id=$1 account_id=$2 api_token=$3
        shift 3
      else
        # CMCP supplies four lines over SSH, never via argv or environment.
        { IFS= read -r zone_name && IFS= read -r zone_id && IFS= read -r account_id && IFS= read -r api_token; } || fail "incomplete domain settings"
      fi
      [[ $zone_id =~ ^[0-9a-f]{32}$ && $account_id =~ ^[0-9a-f]{32}$ && $api_token =~ ^[A-Za-z0-9_-]{20,200}$ ]] || fail "invalid Cloudflare credentials format"
      ;;
    --version=*) VERSION="${argument#--version=}" ;;
    --package=*) PACKAGE="${argument#--package=}" ;;
    --desktop) INSTALL_DESKTOP=1 ;;
    -h|--help) say "Usage: install.sh [--version=X.Y.Z[-preview.N]] [--package=FILE] [--desktop] [--domain ZONE_ID ACCOUNT_ID API_TOKEN | --domain-stdin]"; exit 0 ;;
    *) fail "unknown option (see --help)" ;;
  esac
done

# ------------------------------------------------------------------ checks
step "Checking this server"
[[ $EUID -eq 0 ]] || fail "run the installer as root (for example: sudo bash install.sh)"
[[ "$(ps -p 1 -o comm= 2>/dev/null)" == systemd ]] || fail "systemd is required"
cw_platform_detect || fail "this server's platform is not supported"
cpus="$(nproc)"
memory_mib="$(awk '/^MemTotal:/ {print int($2/1024)}' /proc/meminfo)"
(( cpus >= MIN_CPUS )) || fail "ClaudeWeb needs at least $MIN_CPUS CPU cores (found $cpus)"
(( memory_mib >= MIN_MEMORY_MIB )) || fail "ClaudeWeb needs at least 2 GB of memory (found ${memory_mib} MiB)"

start_logging
printf '%s installer started\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
say "Download and installation details: $INSTALL_LOG"

installed_version=""
if [[ -f $INSTALL_RECORD && -f $CURRENT/VERSION ]]; then
  installed_version="$(cat "$CURRENT/VERSION")"
fi

# The port must be free, or held by ClaudeWeb itself (a repair).
if ss -ltnH "sport = :$PORT" | grep -q . && ! systemctl is-active --quiet "$SERVICE"; then
  fail "port $PORT is already in use by another program (see: ss -ltnp 'sport = :$PORT')"
fi

# ------------------------------------------------------------------ system
step "Installing system packages"
cw_install_dependencies base-gui || fail "system dependencies could not be installed (check the configured APT repositories)"

# ------------------------------------------------------------------ package
step "Getting the release package"
# Resolute mounts /tmp as tmpfs by default. Keep archives and extraction on disk.
WORK="$(mktemp -d /var/tmp/claudeweb-install.XXXXXXXX)" || fail "cannot create install staging directory"
if [[ -z $PACKAGE ]]; then
  # The signed list decides what is installed: nothing in it is used unless
  # the signature checks out under RELEASE_PUBKEY.
  curl -fsSL --retry 3 -o "$WORK/releases.json" "$RELEASES_URL/releases.json" \
    || fail "cannot download the release list from $RELEASES_URL"
  curl -fsSL --retry 3 -o "$WORK/releases.json.minisig" "$RELEASES_URL/releases.json.minisig" \
    || fail "cannot download the release list signature"
  cw_minisign -Vq -P "$RELEASE_PUBKEY" -m "$WORK/releases.json" -x "$WORK/releases.json.minisig" \
    || fail "the release list signature is not valid"
  if [[ -n $VERSION ]]; then
    entry="$(jq -c --arg v "$VERSION" '(.releases[], .previews[]?) | select(.version == $v)' "$WORK/releases.json")"
    [[ -n $entry ]] || fail "release $VERSION is not in the release list"
  else
    entry="$(jq -c '[.releases[] | select(.channel == "stable")] | sort_by(.version | split(".") | map(tonumber)) | last // empty' "$WORK/releases.json")"
    [[ -n $entry ]] || fail "no stable release is published yet; a test release can be installed with --version=X.Y.Z"
  fi
  if [[ $(jq -r .channel <<<"$entry") == preview ]]; then
    preview_key="$(cw_prompt_preview "$VERSION")" || fail "preview key required"
    cw_preview_matches "$entry" "$preview_key" || fail "Invalid preview key / 预览密钥错误"
  fi
  say "Downloading ClaudeWeb $(jq -r .version <<<"$entry") ($(jq -r .channel <<<"$entry"))"
  PACKAGE="$WORK/$(jq -r .package.name <<<"$entry")"
  curl -fsSL --retry 3 -o "$PACKAGE" "$(jq -r .package.url <<<"$entry")" || fail "cannot download the package"
  [[ "$(stat -c %s "$PACKAGE")" == "$(jq -r .package.bytes <<<"$entry")" ]] || fail "the downloaded package has the wrong size"
  [[ "$(sha256sum "$PACKAGE" | cut -d' ' -f1)" == "$(jq -r .package.sha256 <<<"$entry")" ]] \
    || fail "the downloaded package does not match the release list"
  if [[ $(jq -r .channel <<<"$entry") == preview ]]; then
    cw_decrypt_preview "$entry" "$PACKAGE" "$WORK/preview.tar.xz" "$preview_key" || fail "preview verification failed"
    unset preview_key
    PACKAGE="$WORK/preview.tar.xz"
  fi
else
  [[ -f $PACKAGE ]] || fail "package not found: $PACKAGE"
  if [[ -f $PACKAGE.sha256 ]]; then
    (cd "$(dirname "$PACKAGE")" && sha256sum -c --status "$(basename "$PACKAGE").sha256") || fail "the package does not match its .sha256 file"
  fi
fi
free_mib="$(df --output=avail -m "$(dirname "$OPT_DIR")" | tail -n1 | tr -d ' ')"
package_mib=$(( $(stat -c %s "$PACKAGE") / 1048576 + 1 ))
(( free_mib > package_mib * 6 + 2048 )) || fail "not enough free disk space (${free_mib} MiB free)"
tar -xJf "$PACKAGE" -C "$WORK"
unpacked="$(find "$WORK" -mindepth 1 -maxdepth 1 -type d -name 'claudeweb-*' | head -n1)"
[[ -n $unpacked && -f $unpacked/VERSION && -x $unpacked/node/bin/node && -f $unpacked/app/dist-server/server/index.js ]] \
  || fail "this is not a ClaudeWeb release package"
package_version="$(cat "$unpacked/VERSION")"
[[ -z $VERSION || $VERSION == "$package_version" ]] || fail "--version=$VERSION does not match the package ($package_version)"
cw_check_release_platform "$unpacked" || fail "the release package is incompatible with this server; no installed program or data was replaced"
if [[ -n $installed_version && $installed_version != "$package_version" ]]; then
  fail "ClaudeWeb $installed_version is installed; update it with: claudeweb update"
fi
fresh_firefox_defaults=0
if [[ -z $installed_version && ! -e $ENV_FILE && ! -e $DATA_DIR/auth.db &&
      ! -e $ETC_DIR/install.json && ! -d $SERVICE_HOME/.config/claudeweb-browser &&
      -f $unpacked/share/firefox-defaults.json ]]; then
  fresh_firefox_defaults=1
fi
say "ClaudeWeb $package_version$( [[ -n $installed_version ]] && echo ' (repairing the existing installation)')"

step "Creating the claudeweb user and folders"
if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --create-home --home-dir "$SERVICE_HOME" --shell /bin/bash --comment ClaudeWeb "$SERVICE_USER"
fi
install -d -m 0750 -o "$SERVICE_USER" -g "$SERVICE_USER" "$SERVICE_HOME"
install -d -m 0750 -o "$SERVICE_USER" -g "$SERVICE_USER" "$SERVICE_HOME/projects"
install -d -m 0755 -o root -g root "$OPT_DIR" "$RELEASES"
install -d -m 0750 -o root -g "$SERVICE_USER" "$ETC_DIR"
install -d -m 0700 -o "$SERVICE_USER" -g "$SERVICE_USER" "$DATA_DIR"

step "Installing ClaudeWeb $package_version"
target="$RELEASES/$package_version"
if [[ ! -d $target ]]; then
  chown -R root:root "$unpacked"
  mv "$unpacked" "$target.partial"
  mv "$target.partial" "$target"
fi
if (( fresh_firefox_defaults )); then
  printf '%s\n' "$package_version" > "$ETC_DIR/firefox-defaults-managed"
fi
ln -sfn "$target" "$CURRENT.new"
mv -Tf "$CURRENT.new" "$CURRENT"
ln -sfn "$CURRENT/bin/claudeweb" /usr/local/bin/claudeweb

if [[ ! -f $ENV_FILE ]]; then
  cat > "$ENV_FILE" <<EOF
# ClaudeWeb settings, read by $SERVICE. Restart after changes: systemctl restart claudeweb
HOST=127.0.0.1
SERVER_PORT=$PORT
DATABASE_PATH=$DATA_DIR/auth.db
WORKSPACES_ROOT=$SERVICE_HOME
CLAUDE_CLI_PATH=$SERVICE_HOME/.local/bin/claude
CLAUDEWEB_BUNDLED_PLUGINS_DIR=$CURRENT/app/bundled-plugins
CLAUDEWEB_LOGIN_FILE=$ETC_DIR/login.json
CLAUDEWEB_PASSWORD_FILE=$ETC_DIR/password
EOF
fi
# Settings added after the first release are appended, never changed.
ensure_setting() { grep -q "^$1=" "$ENV_FILE" || echo "$1=$2" >> "$ENV_FILE"; }
ensure_setting CLAUDEWEB_UPDATE_SOCKET /run/claudeweb-update.sock
ensure_setting CLAUDEWEB_UPDATE_STATUS /run/claudeweb-update/status.json
if [[ -z $installed_version && -f $CURRENT/share/firefox-release ]]; then
  ensure_setting CLAUDEWEB_DEFAULT_BROWSER firefox
fi
chown root:"$SERVICE_USER" "$ENV_FILE"
chmod 0640 "$ENV_FILE"
# `claudeweb update` reads the list from the same place this installer did.
printf '# Where `claudeweb update` finds the signed release list.\nRELEASES_URL=%s\n' "$RELEASES_URL" > "$UPDATE_CONF"
chmod 0644 "$UPDATE_CONF"

step "Installing the Claude Code CLI"
if [[ ! -x $SERVICE_HOME/.local/bin/claude ]]; then
  # Anthropic's official installer, run as the claudeweb user into its home.
  runuser -u "$SERVICE_USER" -- env -i HOME="$SERVICE_HOME" USER="$SERVICE_USER" LOGNAME="$SERVICE_USER" \
    PATH=/usr/local/bin:/usr/bin:/bin TMPDIR=/var/tmp LANG=C.UTF-8 bash -c 'cd "$HOME" && curl -fsSL https://claude.ai/install.sh | bash' \
    || fail "the Claude Code CLI could not be installed; check the connection to claude.ai and run the installer again"
fi
[[ -x $SERVICE_HOME/.local/bin/claude ]] || fail "the Claude Code CLI was not found after installing it"

step "Installing the browser"
"$CURRENT/bin/claudeweb" install-browser \
  || warn "The built-in browser could not be installed; everything else works. Retry later with: claudeweb install-browser"
if [[ -f $ETC_DIR/firefox-defaults-managed && -f $CURRENT/share/firefox-defaults.json ]]; then
  "$CURRENT/bin/claudeweb" sync-firefox-defaults \
    || warn "The native Firefox and VPS defaults could not be applied. Retry with: claudeweb sync-firefox-defaults"
fi
step "Checking optional ClaudeDesktop installation"
if (( INSTALL_DESKTOP )); then
  # Use the original command name so --desktop works with older release packages too.
  "$CURRENT/bin/claudeweb" install-desktop \
    || warn "ClaudeDesktop could not be installed; ClaudeWeb works. Retry later with: claudeweb install-desktop"
fi

step "Checking swap"
"$CURRENT/bin/claudeweb" swap --auto || warn "Swap was not added; set it later with: claudeweb swap --size=2G"

step "Turning off IPv6"
# Done only when this session itself is not using IPv6, so the change cannot cut it off.
client="${SSH_CONNECTION:-}"
client="${client%% *}"
if [[ $client == *:* && $client != ::ffff:* ]]; then
  warn "This SSH connection uses IPv6, so IPv6 was left on. Connect over IPv4 and run the installer again to turn it off."
elif ! ip -4 route show default | grep -q .; then
  warn "No IPv4 default route found, so IPv6 was left on."
else
  cat > "$IPV6_SYSCTL" <<'EOF'
# Written by the ClaudeWeb installer: ClaudeWeb, its terminal and browser use IPv4 only.
net.ipv6.conf.all.disable_ipv6 = 1
net.ipv6.conf.default.disable_ipv6 = 1
net.ipv6.conf.lo.disable_ipv6 = 1
EOF
  sysctl -q -p "$IPV6_SYSCTL" || warn "IPv6 setting saved; it applies after the next reboot."
fi

step "Setting the login password"
new_password=""
if [[ ! -f $ETC_DIR/login.json ]]; then
  output="$("$CURRENT/bin/claudeweb" password --set)"
  new_password="$(sed -n 's/^New login password: //p' <<<"$output")"
fi

# Claude may use sudo, each time allowed in ClaudeWeb with this password; never without one.
step "Setting the sudo password"
new_sudo_password=""
if [[ ! -f $ETC_DIR/sudo-password ]]; then
  output="$("$CURRENT/bin/claudeweb" sudo-password --set)"
  new_sudo_password="$(sed -n 's/^New sudo password for [a-z]*: //p' <<<"$output")"
fi

step "Starting the service"
install -m 0644 "$CURRENT/share/claudeweb.service" "$UNIT_FILE"
# Settings > About asks root for updates through this socket.
install -m 0644 "$CURRENT/share/claudeweb-update.socket" /etc/systemd/system/claudeweb-update.socket
install -m 0644 "$CURRENT/share/claudeweb-update@.service" /etc/systemd/system/claudeweb-update@.service
systemctl daemon-reload
systemctl enable --now claudeweb-update.socket >/dev/null 2>&1
systemctl enable "$SERVICE" >/dev/null 2>&1
systemctl restart "$SERVICE"
for _ in $(seq 1 120); do
  curl -fsS -m 3 "http://127.0.0.1:$PORT/api/auth/status" >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS -m 3 "http://127.0.0.1:$PORT/api/auth/status" >/dev/null 2>&1 \
  || fail "ClaudeWeb did not start; see: claudeweb logs"

# A repair keeps the record, which also names the version `claudeweb rollback` returns to.
if [[ -z $installed_version ]]; then
  printf '{\n "version": "%s",\n "previous": null,\n "installed_at": "%s"\n}\n' "$package_version" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$INSTALL_RECORD"
  chmod 0644 "$INSTALL_RECORD"
fi

step "Domain (optional)"
DOMAIN_STATE="$ETC_DIR/domain.json"
if (( bind_domain )); then
  printf '%s\n' "$zone_name" "$zone_id" "$account_id" "$api_token" | "$CURRENT/bin/claudeweb" domain --stdin \
    || fail "ClaudeWeb installed, but domain setup failed. Check the Cloudflare settings and retry."
  unset api_token
elif [[ -f $DOMAIN_STATE && "$(jq -r '.phase // empty' "$DOMAIN_STATE")" == ready ]]; then
  install -m 0644 "$CURRENT/share/claudeweb-tunnel.service" /etc/systemd/system/claudeweb-tunnel.service
  systemctl daemon-reload
  say "Domain already set up: https://$(jq -r .hostname "$DOMAIN_STATE")"
elif [[ -t 3 && -r /dev/tty ]] && { : </dev/tty; } 2>/dev/null; then
  # Ctrl+C here only skips this step: the handler keeps the installer going.
  trap 'true' INT
  # Keep interactive explanations and hidden-input prompts visible. They bypass
  # the download log, just like the final passwords.
  "$CURRENT/bin/claudeweb" domain --ask >&3 2>&3 \
    || warn "No domain was set up; ClaudeWeb works without one. Set it up later with: claudeweb domain"
  trap - INT
else
  say "No terminal to ask in; set up a domain later with: claudeweb domain"
fi

# Old release folders are kept for rollback; only the newest few stay.
step "Finishing installation"
{ ls -1dt "$RELEASES"/*/ 2>/dev/null | tail -n +4 | grep -v "/$package_version/\$" | xargs -r rm -rf; } || true

STAGE="done"
server_ip="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
say ""
say "ClaudeWeb $package_version is running."
say ""
if [[ -n $new_password ]]; then
  printf '  Login password:  %s\n' "$new_password" >&3
  echo "  Login password:  (shown on screen only, not saved in this log)" >> "$INSTALL_LOG"
  say "  (show it again with: claudeweb password)"
else
  say "  Login password:  unchanged (show it with: claudeweb password)"
fi
if [[ -n $new_sudo_password ]]; then
  printf '  sudo password:   %s\n' "$new_sudo_password" >&3
  echo "  sudo password:   (shown on screen only, not saved in this log)" >> "$INSTALL_LOG"
  say "  (type it in ClaudeWeb when Claude asks to use sudo; show it again with: claudeweb sudo-password)"
fi
say ""
if [[ -f $DOMAIN_STATE && "$(jq -r '.phase // empty' "$DOMAIN_STATE")" == ready ]]; then
  say "Open https://$(jq -r .hostname "$DOMAIN_STATE") on any device and sign in with the password above."
  say "ClaudeWeb itself only listens on this server (127.0.0.1:$PORT); an SSH tunnel works as well:"
else
  say "ClaudeWeb only listens on this server (127.0.0.1:$PORT). From your computer, open an SSH tunnel:"
fi
say "  ssh -L $PORT:127.0.0.1:$PORT root@${server_ip:-<this server>}"
say "then visit http://localhost:$PORT and sign in with the password above."
if [[ -f $DOMAIN_STATE && "$(jq -r '.phase // empty' "$DOMAIN_STATE")" == ready ]]; then
  say "CMCP can connect through the domain or over SSH."
else
  say "CMCP can also connect to it over SSH. Phones and tablets need a domain: claudeweb domain"
fi
say "Next: sign in to Claude in ClaudeWeb's terminal by running: claude"
say "Manage ClaudeWeb with: claudeweb help"
print_welcome
