#!/bin/sh
# Сборка на своём компьютере и выкладка на сервер без Docker.
# На слабом VPS (512 МБ) TypeScript не собирается — на сервер едет готовый dist/.
#
#   deploy/deploy.sh user@host              — выложить новую версию
#   deploy/deploy.sh user@host --rollback   — вернуть предыдущую версию
#
# Нужен SSH-доступ по ключу (SSH_OPTS — доп. параметры ssh). Сервер подготовлен
# deploy/setup-ubuntu.sh. Каждая версия лежит в /opt/seryoga/releases/<время>,
# бот запускается из ссылки /opt/seryoga/current; хранятся 3 последние версии.
set -eu

TARGET=${1:?Укажите сервер: deploy/deploy.sh user@host [--rollback]}
MODE=${2:-deploy}
DIR=/opt/seryoga
KEEP=3
SSH_OPTS=${SSH_OPTS:-}

# shellcheck disable=SC2086
remote() { ssh $SSH_OPTS "$TARGET" "set -e; SUDO=''; [ \"\$(id -u)\" = 0 ] || SUDO=sudo; $1"; }

if [ "$MODE" = "--rollback" ]; then
  remote "cd $DIR
    CUR=\$(readlink current | xargs basename)
    PREV=\$(ls -1 releases | sort | grep -B1 -x \"\$CUR\" | head -1)
    if [ -z \"\$PREV\" ] || [ \"\$PREV\" = \"\$CUR\" ]; then echo 'Нет предыдущей версии'; exit 1; fi
    \$SUDO ln -sfn releases/\$PREV current
    \$SUDO systemctl restart seryoga
    echo \"Откат: \$CUR → \$PREV\""
  exit 0
fi

cd "$(dirname "$0")/.."
echo '== Проверки и сборка'
npm run check
rm -rf dist
npm run build

RELEASE=$(date -u +%Y%m%d-%H%M%S)
echo "== Выкладка версии $RELEASE в $TARGET:$DIR"
remote "\$SUDO mkdir -p $DIR/releases/$RELEASE && \$SUDO chown \$(id -u) $DIR/releases/$RELEASE"
# shellcheck disable=SC2086
rsync -az -e "ssh $SSH_OPTS" dist public package.json package-lock.json deploy/seryoga.service \
  "$TARGET:$DIR/releases/$RELEASE/"

echo '== Зависимости, переключение и перезапуск'
remote "cd $DIR/releases/$RELEASE
  PREV=\$(readlink -f $DIR/current 2>/dev/null || true)
  if [ -n \"\$PREV\" ] && [ -d \"\$PREV/node_modules\" ] && cmp -s package-lock.json \"\$PREV/package-lock.json\"; then
    cp -al \"\$PREV/node_modules\" node_modules   # зависимости те же — жёсткие ссылки, без скачивания
  else
    \$SUDO npm ci --omit=dev --no-audit --no-fund --loglevel=error
    \$SUDO npm cache clean --force >/dev/null 2>&1
  fi
  \$SUDO install -m 644 seryoga.service /etc/systemd/system/seryoga.service
  \$SUDO systemctl daemon-reload
  \$SUDO ln -sfn releases/$RELEASE $DIR/current
  cd $DIR/releases && ls -1 | sort | head -n -$KEEP | xargs -r \$SUDO rm -rf
  if [ -f $DIR/.env ]; then
    \$SUDO systemctl enable seryoga >/dev/null 2>&1
    \$SUDO systemctl restart seryoga
    sleep 4
    \$SUDO systemctl --no-pager --lines=8 status seryoga
  else
    echo 'Нет $DIR/.env — заполните его и запустите: systemctl enable --now seryoga'
  fi"
