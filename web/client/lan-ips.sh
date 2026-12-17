#!/bin/sh
# Publishes this machine's LAN IPv4 addresses so the client can build party
# links and HTTPS certificates for whatever network the machine is on.
#
# Runs in the `lan-ips` compose service with host networking (a bridged
# container cannot see the host's interfaces) and rewrites, every
# LAN_REFRESH_SECONDS:
#   $LAN_DIR/ips       one address per line, the default-route interface first
#   $LAN_DIR/lan.json  {"ips":[...],"httpsPort":5443}, served as /lan.json
# Docker, VPN and other virtual interfaces are skipped; only private ranges
# (10/8, 172.16/12, 192.168/16) are listed. `--once` writes once and exits.
set -eu
dir=${LAN_DIR:-/lan}
interval=${LAN_REFRESH_SECONDS:-15}
https_port=${CLIENT_HTTPS_PORT:-5443}
case "$https_port" in '' | *[!0-9]*) https_port=443 ;; esac
virtual='^(lo|docker[0-9]*|br-.*|veth.*|virbr.*|vnet.*|cni.*|flannel.*|kube.*|tun.*|tap.*|wg.*|tailscale.*|zt.*|podman.*|lxc.*|lxd.*)$'
private='^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)[0-9.]+$'

lan_ips() {
  primary=$(ip -4 route show 2>/dev/null | awk '$1 == "default" { for (i = 2; i < NF; i++) if ($i == "dev") { print $(i + 1); exit } }')
  ip -4 -o addr show 2>/dev/null | awk '{ split($4, a, "/"); sub(/@.*/, "", $2); print $2, a[1] }' |
    while read -r dev addr; do
      echo "$dev" | grep -Eq "$virtual" && continue
      echo "$addr" | grep -Eq "$private" || continue
      if [ "$dev" = "$primary" ]; then echo "0 $addr"; else echo "1 $addr"; fi
    done | sort | awk '!seen[$2]++ { print $2 }'
}

publish() {
  ips=$(lan_ips)
  json_ips=$(printf '%s\n' "$ips" | awk 'NF { printf "%s\"%s\"", (n++ ? "," : ""), $0 }')
  mkdir -p "$dir"
  printf '%s\n' "$ips" | awk 'NF' > "$dir/.ips.tmp" && mv "$dir/.ips.tmp" "$dir/ips"
  printf '{"ips":[%s],"httpsPort":%s}\n' "$json_ips" "$https_port" > "$dir/.lan.json.tmp" &&
    mv "$dir/.lan.json.tmp" "$dir/lan.json"
  if [ "$ips" != "${last:-}" ]; then
    echo "lan-ips: $(printf '%s' "$ips" | tr '\n' ' ' | sed 's/ $//;s/^$/(none)/')"
    last=$ips
  fi
}

publish
[ "${1:-}" = "--once" ] && exit 0
while sleep "$interval"; do publish; done
