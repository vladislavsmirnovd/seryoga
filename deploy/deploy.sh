#!/bin/sh
# Сборка на своём компьютере и выкладка на сервер без Docker.
# На слабом VPS (512 МБ) TypeScript не собирается — на сервер едет готовый dist/.
#
# Использование:  deploy/deploy.sh user@host [папка на сервере, по умолчанию /opt/seryoga]
# Нужен SSH-доступ по ключу. Сервер подготовлен deploy/setup-ubuntu.sh.
set -eu

TARGET=${1:?Укажите сервер: deploy/deploy.sh user@host}
DIR=${2:-/opt/seryoga}
SSH_OPTS=${SSH_OPTS:-}

cd "$(dirname "$0")/.."
echo '== Проверки и сборка'
npm run check
rm -rf dist
npm run build

echo "== Выкладка в $TARGET:$DIR"
# shellcheck disable=SC2086
rsync -az --delete -e "ssh $SSH_OPTS" dist/ "$TARGET:$DIR/dist/"
# shellcheck disable=SC2086
rsync -az -e "ssh $SSH_OPTS" package.json package-lock.json deploy/seryoga.service "$TARGET:$DIR/"

echo '== Установка зависимостей и перезапуск'
# shellcheck disable=SC2086
ssh $SSH_OPTS "$TARGET" "set -e
  SUDO=''; [ \"\$(id -u)\" = 0 ] || SUDO=sudo
  cd '$DIR'
  \$SUDO npm ci --omit=dev --no-audit --no-fund --loglevel=error
  \$SUDO npm cache clean --force >/dev/null 2>&1
  \$SUDO install -m 644 seryoga.service /etc/systemd/system/seryoga.service
  \$SUDO systemctl daemon-reload
  if [ -f .env ]; then
    \$SUDO systemctl enable --now seryoga >/dev/null 2>&1
    \$SUDO systemctl restart seryoga
    sleep 3
    \$SUDO systemctl --no-pager --lines=5 status seryoga
  else
    echo 'Нет .env — заполните /opt/seryoga/.env и запустите: systemctl enable --now seryoga'
  fi"
