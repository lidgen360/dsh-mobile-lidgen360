# DSH Mobile

Мобильное приложение для управления **DeepSeek Harness**, запущенным на ноутбуке
или сервере. Приложение — тонкий клиент: харнес остаётся на хосте, а телефон
управляет им через обычный Web GUI в WebView.

Список чатов, стриминг ответов, отправка и остановка, форк, approvals, файлы,
терминал и настройки — это тот же интерфейс `dsh web`, поэтому отдельной
реализации чатов в приложении нет.

## Как это работает

```
ноутбук/сервер                          телефон
┌────────────────────────┐   HTTPS    ┌──────────────────┐
│ dsh --profile web      │◄──────────►│ DSH Mobile       │
│  • чаты, агенты, файлы │  туннель   │  • WebView       │
│  • launch-token+cookie │            │  • launcher      │
└────────────────────────┘            └──────────────────┘
```

Авторизация: `dsh web` печатает URL с одноразовым launch-token. Приложение
открывает его, хост выдаёт подписанный cookie (живёт 30 дней, переживает
перезапуск процесса, потому что секрет подписи хранится в credentials-сторе
DSH), и дальше вход уже не требуется.

## 1. Поднять хост

```sh
dsh --profile web --public-url https://<ваш-домен>/ --trusted-host <ваш-домен>
```

`--public-url` меняет только рекламируемый адрес; `--trusted-host` обязателен,
иначе браузер/WebView получит 403 на каждый вызов API.

Варианты доступа (нужен **стабильный** адрес: cookie привязан к authority):

- **Tailscale Funnel** (рекомендуется): `tailscale funnel 3080` → стабильный
  `https://<machine>.<tailnet>.ts.net`.
- **Именованный Cloudflare Tunnel** → стабильный свой домен.
- **Quick-туннель не подходит**: `cloudflared tunnel --url http://127.0.0.1:3080`
  выдаёт случайный поддомен, и cookie перестанет совпадать после перезапуска.
- **LAN**: `dsh --profile web --host <IP-ноутбука>` и `http://<IP>:3080`.

## 2. Собрать приложение

```sh
pnpm install
pnpm build
pnpm exec cap add android   # один раз
pnpm exec cap add ios       # один раз, нужен macOS + Xcode
pnpm exec cap sync
pnpm android:open           # Android Studio
pnpm ios:open               # Xcode
```

### Локальная сборка APK (проверено)

Установлено на машине: OpenJDK 21, Android SDK 36 + build-tools 36.0.0,
Android Studio.

```sh
pnpm android:apk     # build + cap sync + ./gradlew assembleDebug
pnpm android:studio  # открыть проект в Android Studio
```

Результат: `artifacts/dsh-mobile-debug.apk` (≈4 МБ), package
`com.deepseek.dsh.mobile`, minSdk 24, targetSdk 36. Установка на телефон:

```sh
adb install -r artifacts/dsh-mobile-debug.apk
```

iOS: нужен Xcode из App Store (≈15 ГБ, требует Apple ID), а для установки на
устройство — Apple Developer аккаунт. Пока их нет — используйте CI
(`ios.yml` собирает симуляторную сборку без подписи).

## 3. Первый вход

1. Скопируйте строку `dsh web: http://…/?token=…` из вывода хоста.
2. Вставьте её в поле «Адрес сервера» (токен распознается и сохранится) или
   отдельно в поле «Токен».
3. «Подключиться» → откроется GUI харнеса.

## Проверено

- Launcher отрендерен и прогнан в Safari с эмуляцией iPhone 18 Pro
  (вьюпорт 402×833): валидация адреса, распознавание `?token=`, сохранение
  сервера и переход — работают.
- Целевой сценарий: GUI харнеса открывается в мобильном вьюпорте — видны
  список сессий, транскрипт и композер.

![Launcher](docs/launcher.jpg)

![GUI харнеса на телефонном вьюпорте](docs/harness-mobile.jpg)

## Проверка launcher'а без устройства

```sh
pnpm dev                    # http://localhost:5173
pnpm build && pnpm preview  # http://localhost:4173
```

## Иконки и брендинг

`cap add` создал дефолтные иконки. Чтобы поставить брендинг DSH:

```sh
pnpm add -D @capacitor/assets
# assets/icon.png 1024×1024, assets/splash.png 2732×2732
pnpm exec capacitor-assets generate
```

## Ограничения

- **Нет оффлайна** — это тонкий клиент, хост должен быть доступен.
- **HTTP — только для LAN-отладки**: Android-манифест разрешает cleartext,
  iOS — `NSAllowsLocalNetworking`. Для постоянной работы используйте HTTPS-туннель,
  иначе launch-token и cookie идут открытым текстом.
- **iOS**: нет системной кнопки «назад»; чтобы вернуться в launcher, перезапустите
  приложение (Android: системная кнопка «Назад»).
- Смена адреса хоста (новый туннель) требует нового входа с токеном.
- Для установки на реальный iPhone нужна подпись (Apple Developer); CI собирает
  только симуляторную сборку.
