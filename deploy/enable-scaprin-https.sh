#!/bin/sh
set -eu

server_ip=77.68.99.7
for host in scaprin.com www.scaprin.com; do
    ipv4=$(dig @1.1.1.1 +time=3 +tries=1 +noall +answer "$host" A | awk '$4 == "A" {print $5}' | sort -u)
    ipv6=$(dig @1.1.1.1 +time=3 +tries=1 +noall +answer "$host" AAAA | awk '$4 == "AAAA" {print $5}')
    if [ "$ipv4" != "$server_ip" ] || [ -n "$ipv6" ]; then
        printf 'Waiting for public DNS for %s\n' "$host"
        exit 0
    fi
done

certbot certonly --non-interactive --agree-tos --keep-until-expiring \
    --webroot --webroot-path /var/www/scaprin-acme --cert-name scaprin.com \
    -d scaprin.com -d www.scaprin.com --deploy-hook 'systemctl reload nginx'

site=/etc/nginx/sites-enabled/scaprin-https
config=/etc/nginx/sites-available/scaprin-https
if [ ! -L "$site" ]; then
    ln -s "$config" "$site"
    if ! nginx -t; then
        rm "$site"
        exit 1
    fi
fi
nginx -t
systemctl reload nginx

curl -fsS --retry 4 --retry-all-errors --retry-delay 1 --max-time 8 \
    --resolve scaprin.com:443:127.0.0.1 https://scaprin.com/api/health |
    grep -q '"service":"scaprin"'
systemctl disable --now scaprin-https.timer
