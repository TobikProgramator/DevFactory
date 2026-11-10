#!/bin/sh
# Isolated Docker daemon for generated-code sandboxes.
# Adds firewall rules once dockerd is up:
#   * sandboxes with temporary egress (172.31/16) may reach the public internet
#     but never private ranges (host LAN, compose networks, cloud metadata);
#   * preview containers (172.30/16) may answer published-port traffic but may
#     not open outbound connections;
#   * neither may reach this daemon's API port.
set -e

EGRESS_NET=172.31.0.0/16
PREVIEW_NET=172.30.0.0/16

(
  i=0
  until docker -H unix:///var/run/docker.sock info >/dev/null 2>&1; do
    i=$((i + 1)); [ "$i" -gt 120 ] && exit 0; sleep 1
  done
  for dst in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10; do
    iptables -C DOCKER-USER -s "$EGRESS_NET" -d "$dst" -j DROP 2>/dev/null \
      || iptables -I DOCKER-USER -s "$EGRESS_NET" -d "$dst" -j DROP
  done
  iptables -C DOCKER-USER -s "$PREVIEW_NET" -m conntrack --ctstate NEW -j DROP 2>/dev/null \
    || iptables -I DOCKER-USER -s "$PREVIEW_NET" -m conntrack --ctstate NEW -j DROP
  for src in "$EGRESS_NET" "$PREVIEW_NET"; do
    iptables -C INPUT -s "$src" -p tcp --dport 2376 -j DROP 2>/dev/null \
      || iptables -I INPUT -s "$src" -p tcp --dport 2376 -j DROP
  done
  echo "devfactory: sandbox firewall rules installed"
) &

exec dockerd-entrypoint.sh "$@"
