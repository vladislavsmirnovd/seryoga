# seryoga

Discord-бот, который проигрывает в голосовом канале MP3-файлы из папки на VPS. Без YouTube и внешних сервисов.

> Проект в разработке. Полная инструкция по установке появится в версии 1.0.0.

## Быстрый старт (разработка)

Нужны Node.js 22.12+ и FFmpeg.

```sh
npm install
cp .env.example .env   # заполните DISCORD_TOKEN, DISCORD_CLIENT_ID, MUSIC_DIR
npm run deps-report    # должны найтись Opus, FFmpeg и DAVE
npm run dev
```

История изменений — в [CHANGELOG.md](CHANGELOG.md), принципы проекта — в [CONSTITUTION.md](CONSTITUTION.md).

## Лицензия

[MIT](LICENSE).
