#!/usr/bin/env bash
# Local protocol regression. Only the API stand-in and temporary files are used.
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'if [[ -n $mock ]]; then kill "$mock" 2>/dev/null || true; fi; rm -rf -- "$work"' EXIT
mock=''
zone=0123456789abcdef0123456789abcdef
account=fedcba9876543210fedcba9876543210
token=test-api-token-0123456789abcdef
port=$(python3 -c 'import socket; s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')
python3 test-domain-mock.py "$port" "$work/api" "$token" example.test "$zone" "$account" &
mock=$!
CF_API=http://127.0.0.1:$port/client/v4
for _ in $(seq 1 50); do curl -s -o /dev/null "$CF_API" && break; sleep .1; done
TUNNEL_SERVICE=fixture DOMAIN_STATE=$work/domain.json TUNNEL_TOKEN_FILE=$work/run TUNNEL_UNIT=$work/unit CURRENT=$work PORT=3001
source <(sed -n '/^domain_get() /,/^cmd_domain() /{ /^cmd_domain() /!p; }' claudeweb)
die(){ echo "$*" >&2; exit 1; }
install_cloudflared(){ :; }
install(){ :; }
systemctl(){ :; }
domain_check(){ domain_set phase ready; }
domain_status(){ :; }
bind(){ printf '%s\n' "$1" "$zone" "$account" "$2" | domain_from_stdin; }
if bind wrong.test "$token"; then exit 1; fi
if bind example.test invalid-token-0123456789; then exit 1; fi
[[ ! -e $DOMAIN_STATE ]]
bind '' "$token" >"$work/output"
[[ $(domain_get hostname) =~ ^[a-f0-9]{20}\.example\.test$ && $(domain_get phase) == ready ]]
host=$(domain_get hostname)
bind example.test "$token"
if bind different.test "$token"; then exit 1; fi
domain_set phase dns
bind example.test "$token" >>"$work/output"
[[ $host == "$(domain_get hostname)" && $(jq '.dns|length' "$work/api") == 1 ]]
if grep -Fq "$token" "$DOMAIN_STATE" "$work/output"; then exit 1; fi
bash ../install.sh --domain "$zone" "$account" "$token" --help | grep -q -- '--domain'
printf '%s\n' example.test "$zone" "$account" "$token" | bash ../install.sh --domain-stdin --help | grep -q -- '--domain'
if bash ../install.sh --domain bad "$account" "$token" --help >"$work/error" 2>&1; then exit 1; fi
if grep -Fq "$token" "$work/error"; then exit 1; fi
echo "domain input tests passed"
