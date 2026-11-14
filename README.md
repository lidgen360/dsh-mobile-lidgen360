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

Приложение открывает харнес в системном in-app browser (Custom Tab на Android,
SFSafariViewController на iOS): у него есть кнопка закрытия для возврата в
launcher, и он корректно проводит token-exchange.

## Требование к харнесу (важно)

Cookie сессии должен быть `SameSite=Lax`, а не `Strict`. С `Strict` браузер не
отправляет cookie на redirect `303 ./` после cross-site навигации (а запуск из
другого приложения всегда cross-site), поэтому пользователь попадает на
«authentication required».

Два способа получить патченный харнес:

**A. Хотфикс установленного пакета** (быстро, без сборки):

```sh
pnpm hotfix:installed-dsh    # или: bash scripts/hotfix-installed-dsh.sh
# затем перезапустить dsh web
```

Скрипт правит одну строку в `dsh-client-connection/lib/index.js` установленного
пакета. Обновление `dsh` перезапишет файл — повторите хотфикс после апгрейда.
Оригинал сохранён в `patches/dsh-client-connection-lib.index.js.orig`.

**B. Патч исходников** (полноценно, для чекаута):

```sh
cd ~/deepseek-harness
git apply ~/Sites/dsh-mobile/patches/dsh-samesite-lax.patch
DSH_HOME=~/.dsh pnpm dsh --profile web --public-url … --trusted-host …
```

`Lax` по-прежнему не отдаёт cookie на cross-site подресурсы, фреймы и не-GET
запросы, т.е. защита от CSRF сохраняется.

Обе проверки проходят: юнит-тесты `browser-auth.host.spec.ts` — 10/10,
e2e `apps/cli/tests/web-auth.e2e.ts` — 1/1. Хотфикс проверен на установленном
`dsh`: token-exchange отдаёт `SameSite=Lax`.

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
- **LAN (по умолчанию для спаривания)**: плагин `dsh-pair-access` сам публикует
  loopback-харнес на LAN-адресе **тем же портом** — стабильный
  `http://<IP-ноутбука>:3080`; ссылка на панель уже лежит в
  `~/.dsh/dsh-pair-access/panel-url`. Перезапуск харнеса адрес не меняет.
- **LAN с ручным `--host`** (если плагина нет): `dsh --profile web --host <IP>`
  и `http://<IP>:3080`.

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

Проверка на реальном Android-окружении (эмулятор Pixel 7, Android 16 arm64):

- APK `artifacts/dsh-mobile-debug.apk` устанавливается и запускается;
  launcher рендерится корректно.
- Ввод адреса + токена → приложение открывает in-app browser → token-exchange
  проходит → **GUI харнеса полностью загружается** (сайдбар, диалог входа).
- Проверка без устройства: Safari с эмуляцией iPhone 18 Pro (402×833) —
  валидация адреса, распознавание `?token=`, сохранение сервера и переход.

![Launcher на Android](docs/app-android-launcher.png)

![GUI харнеса в приложении](docs/app-harness-gui.png)

![Подключение к установленному dsh с хотфиксом](docs/app-installed-harness.png)

![Launcher на iPhone](docs/launcher.jpg)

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

## Логотип

Знак: один кит в профиль с выпученными глазами — мотив в духе логотипа DeepSeek,
но самостоятельная композиция (два глаза, силуэт и хвост нарисованы заново), поэтому
по авторским правам вопросов нет.

| Файл | Назначение |
|---|---|
| `assets/logo.svg` | векторный мастер (на белом фоне) |
| `assets/icon.png` | 1024×1024 для `@capacitor/assets` |
| `assets/logo-mark.svg` | марка без фона, тёмная |
| `public/logo-mark-light.svg` | марка для тёмного интерфейса |
| `docs/logo/` | выбранный вариант и альтернативы |

Иконки и splash собраны из мастера:

```sh
pnpm exec capacitor-assets generate --android --ios
```

## Спаривание по QR (только из приложения)

QR в панели — не ссылка, а payload `DSHMOBILE1:<base64url JSON>` с полями
`{v, code, origin, challenge, expiresAt, name}`. Обычная камера/сканер покажет
только текст и подключить телефон не может: заявку подписывает ключ устройства.

1. На хосте установлен плагин `dsh-pair-access`; владелец открывает
   `/dsh-pair/panel`, выбирает скоуп и получает QR с одноразовым кодом.
2. В приложении — «Сканировать QR» (MLKit, нужен доступ к камере).
3. Приложение разбирает payload, подписывает `dsh-pair-claim\n<code>\n<challenge>`
   ключом P-256 (WebCrypto, хранится в localStorage launcher-страницы) и открывает
   `<origin>/dsh-pair/claim#app=<base64url(JSON)>`, где JSON —
   `{code, challenge, sig, pub, platform:"android", version, name}`.
4. Харнес проверяет `challenge` и подпись, только затем выдаёт device-cookie и
   показывает GUI с правами выбранного скоупа.

Подпись — ECDSA P-256/SHA-256 в формате IEEE P1363 (raw r||s, 64 байта), не DER;
публичный ключ — SPKI DER в base64url. Сервер должен проверять её с
`dsaEncoding: 'ieee-p1363'`.

Совместимость: старый QR с claim-URL (`/dsh-pair/claim?code=…`) по-прежнему
открывается, но приложение подсказывает обновить панель — такие коды без `challenge`
и без подписи устройства.

Проверка протокола без телефона:

```sh
pnpm check:pair   # node --test scripts/check-pair.mjs
```

![Приложение после спаривания](docs/app-paired-device.png)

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
