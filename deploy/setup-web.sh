#!/bin/sh
# Включает HTTPS для веб-панели: Caddy сам получает и продлевает сертификат Let's Encrypt.
# Запускать на сервере от root:
#   sh setup-web.sh имя.duckdns.org            — панель на https://имя.duckdns.org
#   sh setup-web.sh имя.duckdns.org 20121      — сервер за NAT: панель на https://имя.duckdns.org:20121
# Для сертификата Let's Encrypt должен достучаться до сервера на порты 80/443 —
# за NAT это возможно по IPv6 (в DNS нужна AAAA-запись).
set -eu

DOMAIN=${1:?Укажите домен: sh setup-web.sh имя.duckdns.org [внешний порт]}
HTTPS_PORT=${2:-443}
APP_PORT=${APP_PORT:-8080}

echo '== Caddy (из репозитория Ubuntu)'
DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends caddy
apt-get clean

if [ "$HTTPS_PORT" = 443 ]; then
  SITE=$DOMAIN
  EXTRA=''
else
  SITE="$DOMAIN:$HTTPS_PORT"
  # Кто зашёл на стандартный порт (по IPv6) — отправляем на рабочий адрес.
  EXTRA="$DOMAIN {
	redir https://$DOMAIN:$HTTPS_PORT{uri}
}"
fi

echo "== Caddyfile: https://$SITE → 127.0.0.1:$APP_PORT"
cat > /etc/caddy/Caddyfile <<CADDY
$SITE {
	encode gzip
	reverse_proxy 127.0.0.1:$APP_PORT
	request_body {
		max_size 600MB
	}
}
$EXTRA
CADDY
caddy fmt --overwrite /etc/caddy/Caddyfile >/dev/null 2>&1 || true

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
echo "== Готово: https://$SITE (сертификат появится в течение минуты: journalctl -u caddy -f)"
