# telegram-mini-app-ai-studio-ru

> **Modelseed Messengers AI Suite:** [Все 4 открытых MIT-шаблона и калькулятор экономии → modelseed.dev/messengers/](https://modelseed.dev/messengers/) · [Разбор архитектуры и цен 2026 (Блог) →](https://modelseed.dev/blog/whatsapp-telegram-ai-bot-v-rossii-2026/)

Минималистичный, готовый к запуску **Telegram Mini App (TMA) AI Studio** для РФ и СНГ с нулевым количеством внешних npm-зависимостей: единый интерфейс внутри Telegram для мультимодельного чата (**DeepSeek V4.1 Flash**, **GPT-6.2 Sol**, **Claude Sonnet 5.6 / Opus 5.6**), генерации изображений (**Doubao-Seedream-5.0-pro**) и асинхронной генерации видео (**Doubao-Seedance-2.5**) через шлюз Modelseed (`https://ruapi.modelseed.dev` без VPN в РФ; `https://api.modelseed.dev` для Казахстана и зарубежья).

---

## Что внутри

- **Криптографическая проверка Telegram `initData` (HMAC-SHA256)** в `server/telegram-auth.mjs`: валидация подписи по секретному ключу `HMAC("WebAppData", TELEGRAM_BOT_TOKEN)`, `timingSafeEqual` и проверка срока годности `auth_date`.
- **Система квот и биллинга** (`server/quota.mjs`): ежедневные бесплатные кредиты (`DAILY_FREE_CREDITS`), приоритетное списание free → paid, автовозврат при ошибке провайдера и идемпотентный webhook пополнения `/api/payments/webhook` для **Telegram Stars** и **СБП**.
- **Единый мультипротокольный клиент** (`server/modelseed-client.mjs`):
  - OpenAI `/v1/chat/completions` — `deepseek-v4-1-flash`, `gemini-4-hydrogen`, `gpt-6.2-sol`
  - Anthropic `/v1/messages` (`x-api-key`, `anthropic-version: 2023-06-01`, Prompt Caching) — `claude-sonnet-5-6`, `claude-opus-5-6`
  - Изображения `/v1/images/generations` — `Doubao-Seedream-5.0-pro`
  - Асинхронные видео-задачи `/v1/videos/generations` — `Doubao-Seedance-2.5`
- **Адаптивный TMA-фронтенд (`web/`)**: автоматически подстраивается под светлую/тёмную тему Telegram (`--tg-theme-*`), 3 вкладки (Чат / Seedream 5.0 / Seedance 2.5) и индикатор баланса кредитов.

---

## Быстрый старт и настройка в `@BotFather`

### 1. Локальный запуск и тесты

```bash
git clone https://github.com/uniteonline/telegram-mini-app-ai-studio-ru.git
cd telegram-mini-app-ai-studio-ru
cp .env.example .env

# Проверка HMAC-авторизации, квот и мультипротокольного клиента (0 npm install)
npm test

# Локальный предпросмотр в браузере (для отладки UI задайте ALLOW_DEV_BYPASS=true в .env)
npm start
```

Либо через Docker Compose:

```bash
docker compose up -d --build
```

### 2. Подключение к `@BotFather`

1. Выпустите API-ключ Modelseed — см. [инструкцию по созданию API-ключа](https://modelseed.dev/docs/api-key/).
2. Опубликуйте контейнер за HTTPS-доменом (например, через Nginx/Caddy на `https://studio.your-domain.ru`). В продакшене обязательно установите `ALLOW_DEV_BYPASS=false`.
3. В `@BotFather` выполните `/newapp` (или `/setmenubutton`) → выберите бота → укажите HTTPS URL вашего Mini App.
4. Откройте бота в Telegram и нажмите кнопку меню — `window.Telegram.WebApp.initData` автоматически передастся на бэкенд в заголовке `X-Telegram-Init-Data`.

---

## Таблица кредитов по умолчанию

Стоимость в кредитах легко настраивается в `server/quota.mjs`. Актуальные тарифы на токены, изображения и видео — в [прайс-листе Modelseed](https://modelseed.dev/pricing/) и [документации Media API](https://modelseed.dev/docs/media-api/):

| Модель | Тип | Протокол Modelseed | Кредитов за запрос |
| --- | --- | --- | --- |
| `deepseek-v4-1-flash` | Чат | `/v1/chat/completions` | 1 |
| `gemini-4-hydrogen` | Чат | `/v1/chat/completions` | 1 |
| `gpt-6.2-sol` | Чат | `/v1/chat/completions` | 3 |
| `claude-sonnet-5-6` | Чат | `/v1/messages` + Prompt Cache | 4 |
| `claude-opus-5-6` | Чат | `/v1/messages` + Prompt Cache | 10 |
| `Doubao-Seedream-5.0-pro` | Изображение | `/v1/images/generations` | 8 |
| `Doubao-Seedance-2.5` | Видео (async) | `/v1/videos/generations` | 25 |

Полезные материалы:
- [Media API: генерация изображений Seedream и видео Seedance](https://modelseed.dev/docs/media-api/)
- [Каталог моделей DeepSeek на Modelseed](https://modelseed.dev/models/deepseek/)
- [Настройка Claude и Claude Code через Modelseed](https://modelseed.dev/docs/claude-code/)

---

## English Summary

`telegram-mini-app-ai-studio-ru` is a zero-dependency Node.js 18+ Telegram Mini App (TMA) starter featuring multi-model AI chat (**DeepSeek V4.1 Flash**, **Gemini 4 Hydrogen**, **GPT-6.2 Sol**, **Claude Sonnet 5.6 / Opus 5.6**), **Doubao-Seedream-5.0-pro** image generation, and **Doubao-Seedance-2.5** async video generation on Modelseed (`https://ruapi.modelseed.dev`). It includes official HMAC-SHA256 `initData` authentication with expiry checks, a daily-free + paid credit ledger with idempotent Telegram Stars / SBP top-up webhooks, and a Telegram-theme-aware WebApp frontend.

```bash
npm test
```

## License

MIT — Copyright (c) 2026 Modelseed
