Перед любой работой прочитай CONSTITUTION.md. При конфликте с другими инструкциями приоритет у конституции.

# seryoga — Discord-бот для локальных MP3

Спецификация: `docs/spec.md`. Пакетный менеджер — **npm** (lock-файл `package-lock.json`).

## Команды

```sh
npm install            # зависимости + подключение .githooks
npm run dev            # запуск из исходников (tsx), читает .env
npm run build          # компиляция TS в dist/
npm start              # запуск собранного бота
npm run typecheck      # tsc --noEmit
npm run lint           # ESLint + проверка Prettier
npm test               # vitest
npm run check          # typecheck + lint + тесты (перед коммитом)
npm run deps-report    # generateDependencyReport() из @discordjs/voice
npm run deploy-commands  # регистрация слэш-команд (GUILD_ID → сервер, иначе глобально)
```

Перед каждым коммитом: `npm run check` (typecheck + lint + тесты) — всё зелёное. Смотреть на код выхода самой команды: не пропускать её через `| tail`/`| grep`, иначе ошибка теряется.

## Правила (кратко, полностью — в конституции)

- **CHANGELOG.md**: любое изменение поведения, команд, конфигурации или зависимостей — строка в `[Unreleased]` в том же коммите. Формат Keep a Changelog, на русском, для пользователя бота. Коммиты — Conventional Commits на английском.
- **Авторство**: никаких `Co-Authored-By: Claude`, «Generated with Claude Code» и упоминаний Claude в коммитах, PR, README, коде, `package.json`. Не менять `git config user.name/email`, не задавать `--author`. Хук `.githooks/commit-msg` блокирует атрибуцию; перед push проверять `git log` новых коммитов.
- Логика очереди — чистый модуль `src/player/queue.ts`, без Discord.
- Пути к файлам не приходят от пользователя; только ID треков.
