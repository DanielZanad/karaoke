#!/bin/sh
# Keeps the HTTPS certificate valid for the addresses phones use to reach this
# machine (browsers only allow microphones on secure origins).
#
# The generated certificate is self-signed (CN=karaoke-local) and covers
# localhost, 127.0.0.1, the machine's current LAN IPs (from the `lan-ips`
# service, in /lan/ips) and the extra names/IPs in TLS_HOSTS. It is created on
# first start and re-created whenever one of those is missing, e.g. after
# moving to another network. A certificate you mount yourself at
# /etc/nginx/certs (tls.crt + tls.key, e.g. from mkcert) is never replaced.
#
# Usage: tls-cert.sh            ensure the certificate (container start)
#        tls-cert.sh --watch    re-check every TLS_CHECK_SECONDS, reload nginx
set -eu
dir=/etc/nginx/certs
lan=/lan/ips

wait_for_lan() {
  # On boot, give the lan-ips service a moment to publish fresh addresses.
  waited=0
  while [ "$waited" -lt "${LAN_WAIT_SECONDS:-20}" ]; do
    if [ -f "$lan" ] && [ $(($(date +%s) - $(stat -c %Y "$lan"))) -lt 30 ]; then return 0; fi
    sleep 1
    waited=$((waited + 1))
  done
  echo "tls-cert: no fresh LAN addresses from the lan-ips service; using $( [ -f "$lan" ] && echo 'the last known ones' || echo 'none')"
}

# One subjectAltName entry per line: DNS:name or IP:address.
wanted() {
  echo "DNS:localhost"
  echo "IP:127.0.0.1"
  { [ -f "$lan" ] && cat "$lan"; echo "${TLS_HOSTS:-}" | tr ', ' '\n\n'; } | while read -r host; do
    [ -n "$host" ] || continue
    if echo "$host" | grep -Eq '^[0-9]+(\.[0-9]+){3}$|:'; then echo "IP:$host"
    elif echo "$host" | grep -Eq '^[A-Za-z0-9*]([A-Za-z0-9.-]*[A-Za-z0-9])?$'; then echo "DNS:$host"
    else echo "tls-cert: ignoring invalid TLS_HOSTS entry: $host" >&2
    fi
  done | awk '!seen[$0]++'
}

present() {
  openssl x509 -in "$dir/tls.crt" -noout -ext subjectAltName 2>/dev/null |
    tail -n +2 | tr ',' '\n' | sed 's/^ *//;s/^IP Address:/IP:/' | awk 'NF'
}

ours() {
  openssl x509 -in "$dir/tls.crt" -noout -subject 2>/dev/null | grep -Eq 'CN ?= ?karaoke-local'
}

# Prints the missing entries; empty when the certificate covers everything.
missing() {
  have=$(present)
  wanted | while read -r entry; do
    printf '%s\n' "$have" | grep -qxF "$entry" || echo "$entry"
  done
}

# Returns 0 when it (re)generated the certificate.
ensure() {
  if [ -f "$dir/tls.crt" ] && [ -f "$dir/tls.key" ]; then
    gaps=$(missing)
    [ -z "$gaps" ] && return 1
    if ! ours; then
      echo "tls-cert: your certificate does not cover $(echo $gaps); it is left as is"
      return 1
    fi
    echo "tls-cert: certificate lacks $(echo $gaps); generating a new one"
  fi
  mkdir -p "$dir"
  san=$(wanted | paste -sd, -)
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=karaoke-local" \
    -addext "subjectAltName=$san" -keyout "$dir/.tls.key.tmp" -out "$dir/.tls.crt.tmp" 2>/dev/null
  mv "$dir/.tls.key.tmp" "$dir/tls.key"
  mv "$dir/.tls.crt.tmp" "$dir/tls.crt"
  echo "tls-cert: generated a self-signed certificate for $san"
  return 0
}

if [ "${1:-}" = "--watch" ]; then
  while sleep "${TLS_CHECK_SECONDS:-30}"; do
    if ensure; then nginx -s reload && echo "tls-cert: nginx reloaded with the new certificate"; fi
  done
fi

wait_for_lan
ensure || true
# Follow network changes while the container runs.
"$0" --watch &
