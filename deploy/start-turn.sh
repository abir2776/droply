#!/bin/sh
set -eu
: "${TURN_HOST:?Set TURN_HOST to your TURN DNS hostname}"
: "${TURN_SECRET:?Set a strong TURN_SECRET}"
set --
if [ -n "${TURN_EXTERNAL_IP:-}" ]; then
  set -- "--external-ip=$TURN_EXTERNAL_IP"
fi
exec turnserver \
  --log-file=stdout --simple-log --pidfile=/tmp/turnserver.pid --no-cli --no-tls --no-dtls \
  --listening-port=3478 --min-port=49160 --max-port=49200 \
  --fingerprint --use-auth-secret --static-auth-secret="$TURN_SECRET" \
  --realm="$TURN_HOST" --server-name="$TURN_HOST" \
  --no-multicast-peers --no-tcp-relay \
  --denied-peer-ip=0.0.0.0-0.255.255.255 \
  --denied-peer-ip=10.0.0.0-10.255.255.255 \
  --denied-peer-ip=127.0.0.0-127.255.255.255 \
  --denied-peer-ip=169.254.0.0-169.254.255.255 \
  --denied-peer-ip=172.16.0.0-172.31.255.255 \
  --denied-peer-ip=192.168.0.0-192.168.255.255 \
  --denied-peer-ip=224.0.0.0-255.255.255.255 \
  --denied-peer-ip=::1 --denied-peer-ip=fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff \
  --denied-peer-ip=fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff \
  --user-quota=8 --total-quota=100 --max-bps=3000000 "$@"
