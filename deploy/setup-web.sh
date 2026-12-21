#!/bin/sh
# Включает HTTPS для веб-панели: Caddy сам получает и продлевает сертификат Let's Encrypt.
# Запускать на сервере от root:  sh setup-web.sh имя.duckdns.org
# Перед запуском: домен указывает на IP сервера, порты 80 и 443 открыты.
set -eu

DOMAIN=${1:?Укажите домен: sh setup-web.sh имя.duckdns.org}
PORT=${2:-8080}

echo '== Caddy (из репозитория Ubuntu)'
DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends caddy
apt-get clean

echo "== Caddyfile для $DOMAIN → 127.0.0.1:$PORT"
cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:$PORT
	request_body {
		max_size 600MB
	}
}
CADDY

echo '== Ограничение памяти Caddy (слабый VPS)'
mkdir -p /etc/systemd/system/caddy.service.d
cat > /etc/systemd/system/caddy.service.d/90-seryoga.conf <<'UNIT'
[Service]
Environment=GOMEMLIMIT=60MiB
MemoryHigh=90M
MemoryMax=150M
UNIT
systemctl daemon-reload
systemctl enable caddy >/dev/null 2>&1
systemctl restart caddy
sleep 2
systemctl --no-pager --lines=5 status caddy
echo "== Готово: https://$DOMAIN (сертификат появится в течение минуты)"
