# seryoga

Discord-бот, который проигрывает в голосовом канале MP3-файлы из папки на вашем сервере. Без YouTube и внешних сервисов: только ваша музыка.

- Слэш-команды и постоянная панель с кнопками: пауза, следующий/предыдущий, повтор, перемешивание, очередь с перестановкой треков, поиск по библиотеке.
- Загрузка MP3 и ZIP-архивов с MP3 прямо из Discord (для DJ и администраторов).
- Работает 24/7 на маленьком VPS (1 vCPU, 1 ГБ RAM): в простое ~55 МБ памяти.

## Содержание

1. [Создание бота в Discord](#1-создание-бота-в-discord)
2. [Установка на VPS (Docker)](#2-установка-на-vps-docker)
3. [Музыка](#3-музыка)
4. [Команды и панель](#4-команды-и-панель)
5. [Обслуживание: логи, обновление, резервные копии](#5-обслуживание)
6. [Без Docker (systemd)](#6-без-docker-systemd)
7. [Настройки (.env)](#7-настройки-env)
8. [Решение проблем](#8-решение-проблем)
9. [Разработка](#9-разработка)

## 1. Создание бота в Discord

1. Откройте <https://discord.com/developers/applications> → **New Application**, назовите бота.
2. **General Information** → скопируйте **Application ID** — это `DISCORD_CLIENT_ID`.
3. **Bot** → **Reset Token** → скопируйте токен — это `DISCORD_TOKEN`. Discord показывает его один раз; никому его не отправляйте.
4. Там же выключите **Public Bot** (приглашать бота сможете только вы). **Privileged Gateway Intents** не нужны.
5. ID сервера (`GUILD_ID`): в Discord включите _Настройки → Расширенные → Режим разработчика_, затем ПКМ по серверу → **Копировать ID сервера**.

Ссылку-приглашение с нужными правами бот печатает сам (см. шаг 2.6). Права: просмотр каналов, отправка сообщений, встраивание ссылок, чтение истории, подключение к голосовому каналу и речь.

## 2. Установка на VPS (Docker)

Проверено на чистом Ubuntu 24.04. Всё ниже выполняется на сервере по SSH.

### 2.1. Docker и git

```sh
sudo apt update
sudo apt install -y docker.io docker-compose-v2 git
sudo usermod -aG docker "$USER"   # чтобы запускать docker без sudo
newgrp docker                     # или перелогиньтесь
```

### 2.2. Код

```sh
sudo git clone https://github.com/vladislavsmirnovd/seryoga.git /opt/seryoga
sudo chown -R "$USER": /opt/seryoga
cd /opt/seryoga
```

### 2.3. Папки для музыки и данных

Бот в контейнере работает от пользователя с UID 1000: ему нужна запись только в папку загрузок и в `data/`.

```sh
sudo mkdir -p /srv/music/uploads
sudo chown 1000:1000 /srv/music/uploads
mkdir -p data && sudo chown 1000:1000 data
```

### 2.4. Настройки

```sh
cp .env.example .env
nano .env
```

Заполните `DISCORD_TOKEN`, `DISCORD_CLIENT_ID` и `GUILD_ID`. `MUSIC_DIR` в Docker не нужен (его задаёт `docker-compose.yml`). Если музыка лежит не в `/srv/music`, укажите путь в `MUSIC_HOST_DIR`.

### 2.5. Запуск

```sh
docker compose up -d --build
docker compose logs -f        # Ctrl+C — выйти из логов (бот продолжит работать)
```

В логах должно появиться `"msg":"Бот в сети"`.

### 2.6. Приглашение и регистрация команд

```sh
docker compose logs | grep -o 'https://discord.com/oauth2[^"]*' | tail -1
```

Откройте ссылку и добавьте бота на сервер. Затем зарегистрируйте слэш-команды:

```sh
docker compose run --rm seryoga node dist/deploy-commands.js
```

С `GUILD_ID` команды появляются на сервере сразу; без него — глобально, в течение часа. Если команды не видны, перезапустите Discord (Ctrl+R).

### 2.7. Панель

В нужном текстовом канале выполните `/panel` и закрепите сообщение. Готово.

## 3. Музыка

### С компьютера на сервер

Любой способ, которым вы копируете файлы на VPS: `scp`, `rsync`, SFTP-клиент (FileZilla, Cyberduck, WinSCP).

```sh
rsync -av --progress ~/Music/ user@IP-сервера:/srv/music/
```

Затем в Discord: `/rescan`. Подпапки читаются рекурсивно; скрытые файлы и всё, кроме `.mp3`, пропускаются.

### Через Discord

DJ и администраторы могут загружать файлы прямо из чата:

- `/upload file:<файл>` — до 5 файлов за раз, MP3 или ZIP-архивы с MP3;
- или отправьте файлы обычным сообщением, затем ПКМ по сообщению (на телефоне — долгое нажатие) → **Приложения** → **Загрузить в seryoga**.

Бот проверяет каждый файл (настоящий MP3 со звуком), сохраняет в `/srv/music/uploads` и сразу добавляет в библиотеку. MP3 из архива попадают в папку `uploads/<имя архива>`, остальное содержимое архива пропускается. Существующие файлы не перезаписываются; если на диске остаётся меньше 1 ГБ, загрузка отклоняется.

Лимиты бота: один MP3 — до `UPLOAD_MAX_MB` (50 МБ), архив и сумма распакованного — до `UPLOAD_ZIP_MAX_MB` (500 МБ), до 200 MP3 в архиве. Учтите, что сам Discord без Nitro пропускает вложения только до ~10 МБ — большие подборки удобнее делить на несколько архивов или класть через SFTP.

## 4. Команды и панель

| Команда                             | Что делает                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------ |
| `/play [track]`                     | Без параметра — вся библиотека (или продолжить после паузы); с параметром — трек в очередь |
| `/playnext track`                   | Поставить трек сразу после текущего                                                        |
| `/pause`, `/resume`                 | Пауза / продолжить                                                                         |
| `/skip`, `/previous`                | Следующий / предыдущий трек (через 5 с — текущий сначала)                                  |
| `/stop`                             | Остановить и очистить очередь, остаться в канале                                           |
| `/repeat mode`                      | Повтор: выкл / текущий трек / вся очередь                                                  |
| `/shuffle`                          | Перемешать оставшуюся очередь                                                              |
| `/queue [page]`                     | Показать очередь                                                                           |
| `/move from to`, `/remove position` | Переставить / убрать трек в очереди                                                        |
| `/clear`                            | Очистить очередь, кроме текущего трека                                                     |
| `/nowplaying`                       | Что сейчас играет                                                                          |
| `/tracks [search] [page]`           | Список треков библиотеки                                                                   |
| `/panel`                            | Опубликовать панель управления с кнопками                                                  |
| `/upload file`                      | Загрузить MP3 или ZIP с MP3 (DJ и администраторы)                                          |
| `/join`, `/leave`                   | Зайти в ваш голосовой канал / выйти, очистив очередь                                       |
| `/rescan`                           | Перечитать папку с музыкой (DJ и администраторы)                                           |

**Панель** (`/panel`) — постоянное сообщение с кнопками: всё то же без набора команд, плюс окна «Очередь» (выбор трека, выше/ниже, играть следующим/сейчас, удалить, переместить) и «Все треки» (листание, поиск, добавление). На сервере одна панель; повторный `/panel` переносит её. После перезапуска бота панель продолжает работать.

**Кто может управлять:** любой, кто сидит в голосовом канале бота. DJ-роль (`DJ_ROLE_ID`) и администраторы сервера — откуда угодно; только они могут загружать музыку и делать `/rescan`.

**Автовыход:** если в канале бота никого не осталось или ничего не играет, через `IDLE_TIMEOUT_SEC` (5 минут) бот выходит.

## 5. Обслуживание

Все команды — из `/opt/seryoga`.

| Задача                         | Команда                                                    |
| ------------------------------ | ---------------------------------------------------------- |
| Логи                           | `docker compose logs -f --tail 100`                        |
| Перезапуск                     | `docker compose restart`                                   |
| Остановить / запустить         | `docker compose down` / `docker compose up -d`             |
| Проверить голосовые библиотеки | `docker compose run --rm seryoga node dist/deps-report.js` |
| Память и CPU                   | `docker stats seryoga`                                     |

**Обновление:**

```sh
cd /opt/seryoga
git pull
docker compose up -d --build
docker compose run --rm seryoga node dist/deploy-commands.js   # если менялись команды
docker image prune -f                                          # убрать старые образы
```

Что изменилось — в [CHANGELOG.md](CHANGELOG.md).

**Резервная копия:** музыка — `/srv/music`, настройки — `/opt/seryoga/.env`, состояние (панель, режим повтора) — `/opt/seryoga/data/state.json`. Очередь между перезапусками не сохраняется.

Бот перезапускается сам при падении и после перезагрузки сервера (`restart: unless-stopped`). При остановке он выходит из голосовых каналов и переводит панель в «офлайн».

## 6. Без Docker (systemd)

Если Docker не нужен:

```sh
# Node.js 22.12+ (например, из NodeSource) и FFmpeg
sudo apt install -y ffmpeg git build-essential python3
sudo useradd --system --home /opt/seryoga --shell /usr/sbin/nologin seryoga
sudo git clone https://github.com/vladislavsmirnovd/seryoga.git /opt/seryoga
cd /opt/seryoga
sudo npm ci && sudo npm run build && sudo npm prune --omit=dev
sudo cp .env.example .env && sudo nano .env          # MUSIC_DIR=/srv/music
sudo mkdir -p data /srv/music/uploads
sudo chown -R seryoga: /opt/seryoga/data /srv/music/uploads
sudo chown root:seryoga .env && sudo chmod 640 .env
sudo cp deploy/seryoga.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now seryoga
sudo -u seryoga node dist/deploy-commands.js
journalctl -u seryoga -f
```

## 7. Настройки (.env)

| Переменная          | Обязательна | По умолчанию | Назначение                                                     |
| ------------------- | ----------- | ------------ | -------------------------------------------------------------- |
| `DISCORD_TOKEN`     | да          | —            | Токен бота                                                     |
| `DISCORD_CLIENT_ID` | да          | —            | ID приложения                                                  |
| `GUILD_ID`          | нет         | —            | Сервер для мгновенной регистрации команд; пусто — глобально    |
| `MUSIC_DIR`         | да\*        | —            | Папка с MP3 (\*в Docker задана в `docker-compose.yml`)         |
| `MUSIC_HOST_DIR`    | нет         | `/srv/music` | Только Docker: папка с музыкой на сервере                      |
| `DJ_ROLE_ID`        | нет         | —            | Роль, которой можно управлять откуда угодно и загружать музыку |
| `IDLE_TIMEOUT_SEC`  | нет         | `300`        | Через сколько выйти из пустого канала или после конца очереди  |
| `UPLOAD_MAX_MB`     | нет         | `50`         | Максимальный размер одного MP3 при загрузке через Discord      |
| `UPLOAD_ZIP_MAX_MB` | нет         | `500`        | Максимальный размер архива и суммы распакованных MP3           |
| `DATA_DIR`          | нет         | `./data`     | Где хранить `state.json`                                       |
| `LOG_LEVEL`         | нет         | `info`       | `fatal`, `error`, `warn`, `info`, `debug`, `trace`             |

## 8. Решение проблем

- **Бот не запускается, в логах «Неверная конфигурация»** — не заполнена переменная из списка в сообщении; проверьте `.env`.
- **«MUSIC_DIR не найдена»** — проверьте `MUSIC_HOST_DIR` (Docker) или `MUSIC_DIR` (systemd) и что папка существует.
- **Команды не появляются** — выполните регистрацию команд (шаг 2.6) и перезапустите Discord. Ошибка `Missing Access` при регистрации — бот ещё не приглашён на сервер.
- **Бот заходит в канал, но звука нет** — `docker compose run --rm seryoga node dist/deps-report.js` должен показать Opus, FFmpeg и DAVE. Проверьте, что у бота есть право «Говорить» в канале и что исходящий UDP с сервера не заблокирован файрволом.
- **Загрузка через Discord: «не удалось сохранить файл»** — у папки `/srv/music/uploads` неверный владелец: `sudo chown 1000:1000 /srv/music/uploads`.
- **Панель не обновляется** — если сообщение панели удалили, бот ждёт новой `/panel`.

## 9. Разработка

Нужны Node.js 22.12+ и FFmpeg.

```sh
npm install
cp .env.example .env     # DISCORD_TOKEN, DISCORD_CLIENT_ID, GUILD_ID, MUSIC_DIR
npm run deps-report      # должны найтись Opus, FFmpeg и DAVE
npm run deploy-commands
npm run dev
npm run check            # typecheck + lint + тесты
```

Принципы проекта — в [CONSTITUTION.md](CONSTITUTION.md), история изменений — в [CHANGELOG.md](CHANGELOG.md).

## Лицензия

[MIT](LICENSE).
