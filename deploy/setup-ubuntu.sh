#!/bin/sh
# Разовая подготовка Ubuntu 24.04 к запуску seryoga без Docker (для слабых VPS).
# Запускать на сервере от root:  sh setup-ubuntu.sh
# Повторный запуск безопасен.
set -eu

APP_DIR=/opt/seryoga
MUSIC_DIR=${MUSIC_DIR:-/srv/music}
NODE_MAJOR=24

if systemd-detect-virt --container >/dev/null 2>&1; then
  # В контейнере (LXC, OpenVZ) swap и sysctl задаёт хостинг.
  echo "== Контейнер $(systemd-detect-virt): swap пропускаю"
else
  echo '== Swap (1 ГБ), если его нет'
  if ! swapon --show | grep -q .; then
    fallocate -l 1G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=1024
    chmod 600 /swapfile
    mkswap /swapfile
    swapon /swapfile
    grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi
  echo 'vm.swappiness=10' > /etc/sysctl.d/90-seryoga.conf
  sysctl -q -p /etc/sysctl.d/90-seryoga.conf || true
fi

echo '== Логи systemd: не больше 100 МБ'
mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=100M\n' > /etc/systemd/journald.conf.d/90-seryoga.conf
systemctl restart systemd-journald

echo '== Тише в фоне: обновления — ночью, без дублирующих логов'
# Фоновые задачи Ubuntu в случайное время съедают CPU и на слабом VPS дают заикания звука.
# Обновления пакетов — ночью (01:00–01:30 UTC = 04:00–04:30 МСК), реклама и Ubuntu Pro — выкл.
for t in apt-daily apt-daily-upgrade; do
  mkdir -p /etc/systemd/system/$t.timer.d
  printf '[Timer]\nOnCalendar=\nOnCalendar=*-*-* 01:00\nRandomizedDelaySec=30m\n' \
    > /etc/systemd/system/$t.timer.d/90-seryoga.conf
done
for t in motd-news.timer ua-timer.timer; do
  systemctl disable --now $t >/dev/null 2>&1 || true
done
# rsyslog дублирует журнал systemd в /var/log/syslog — лишняя запись на диск.
systemctl disable --now rsyslog >/dev/null 2>&1 || true
systemctl daemon-reload

echo '== FFmpeg и утилиты'
apt-get update -q
DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends ffmpeg rsync ca-certificates curl xz-utils
apt-get clean

echo "== Node.js $NODE_MAJOR (официальная сборка с nodejs.org)"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" != "$NODE_MAJOR" ]; then
  case "$(uname -m)" in
    x86_64) ARCH=x64 ;;
    aarch64) ARCH=arm64 ;;
    *) echo "Неизвестная архитектура $(uname -m)"; exit 1 ;;
  esac
  BASE="https://nodejs.org/dist/latest-v$NODE_MAJOR.x"
  TMP=$(mktemp -d)
  curl -fsSL "$BASE/SHASUMS256.txt" -o "$TMP/SHASUMS256.txt"
  FILE=$(grep -o "node-v[0-9.]*-linux-$ARCH.tar.xz" "$TMP/SHASUMS256.txt" | head -1)
  curl -fsSL "$BASE/$FILE" -o "$TMP/$FILE"
  (cd "$TMP" && grep " $FILE\$" SHASUMS256.txt | sha256sum -c -)
  tar -xJf "$TMP/$FILE" -C /usr/local --strip-components=1 --exclude='*/include' --exclude='*/share/doc'
  rm -rf "$TMP"
fi
node -v

echo '== Пользователь и папки'
id seryoga >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin seryoga
mkdir -p "$APP_DIR/data" "$APP_DIR/releases" "$MUSIC_DIR/uploads"
chown seryoga:seryoga "$APP_DIR/data" "$MUSIC_DIR/uploads"

echo '== Готово. Дальше: выложить код (deploy/deploy.sh) и заполнить .env'
