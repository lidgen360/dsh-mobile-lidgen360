# Lidgen 360 DSH Mobile

Мобильное приложение для управления **DeepSeek Harness**, запущенным на ноутбуке
или сервере. Приложение — тонкий клиент: харнес остаётся на хосте, а телефон
управляет им через обычный Web GUI в WebView.

Lidgen 360 DSH Mobile — независимый клиент проекта DeepSeek Harness. Не
аффилирован с DeepSeek; DeepSeek и DeepSeek Harness — продукты и товарные знаки
DeepSeek.

[Скачать APK](https://github.com/lidgen360/dsh-mobile-lidgen360/releases) ·
[Сайт](https://dsh-mobile.lidogenerator.top/) ·
[Issues и обратная связь](https://github.com/lidgen360/dsh-mobile-lidgen360/issues)

Список чатов, стриминг ответов, отправка и остановка, форк, approvals, файлы,
терминал и настройки — это тот же интерфейс `dsh web`, поэтому отдельной
реализации чатов в приложении нет.

## Как это работает

```
ноутбук/сервер                          телефон
┌────────────────────────┐   HTTPS    ┌──────────────────┐
│ dsh --profile web      │◄──────────►│ Lidgen 360 DSH   │
│  • чаты, агенты, файлы │  туннель   │  • WebView       │
│  • launch-token+cookie │            │  • launcher      │
└────────────────────────┘            └──────────────────┘
```

Авторизация: `dsh web` печатает URL с одноразовым launch-token. Приложение
открывает его, хост выдаёт подписанный cookie (живёт 30 дней, переживает
перезапуск процесса, потому что секрет подписи хранится в credentials-сторе
DSH), и дальше вход уже не требуется.

Приложение открывает харнес в **собственном WebView**: cookie сохраняется в
CookieManager до перехода, поэтому следующие запросы уже авторизованы. Раньше
использовался Custom Tab/SFSafariViewController, но cookie оставалась в его
контексте и GUI отвечал 401.

## Требование к харнесу (важно)

Cookie сессии сервер отдаёт с `SameSite=Strict`. С `Strict` браузер не отправляет
cookie на redirect `303 ./` после cross-site навигации (а запуск из другого
приложения всегда cross-site), поэтому пользователь попадает на
«authentication required». Приложение при сохранении cookie приводит `Strict` к
`Lax` (см. `AuthCookiePlugin`), а для входа в обычном браузере по-прежнему нужен
хотфикс сервера на `Lax`.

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
git apply /path/to/dsh-mobile-lidgen360/patches/dsh-samesite-lax.patch
DSH_HOME=~/.dsh pnpm dsh --profile web --public-url … --trusted-host …
```

`Lax` по-прежнему не отдаёт cookie на cross-site подресурсы, фреймы и не-GET
запросы, т.е. защита от CSRF сохраняется.

Обе проверки проходят: юнит-тесты `browser-auth.host.spec.ts` — 10/10,
e2e `apps/cli/tests/web-auth.e2e.ts` — 1/1. Хотфикс проверен на установленном
`dsh`: token-exchange отдаёт `SameSite=Lax`.

## Запуск и настройки (1.6.0)

- Сохранённый **основной сервер** открывается сразу при запуске: приложение
  параллельно проверяет его адреса (LAN и публичный) и переходит в работающий,
  без экрана выбора сервера.
- **Первый запуск** — форма подключения: адрес с токеном или QR панели.
- **Серверы меняются в настройках внутри приложения.** В телефонном экране
  (`dsh-mobile-ui`) откройте меню с иконкой настроек в шапке, затем
  «Сменить сервер» — приложение откроет «Настройки» с основным сервером,
  списком сохранённых, добавлением и удалением. Если сервер не ответил при
  запуске, на экране ожидания есть кнопки «Повторить» и «Настройки».
- Вход сохраняется в cookie на 30 дней; клиент сохраняет Max-Age/Expires и
  приводит `SameSite=Strict` к `Lax`, чтобы переход из локальной страницы
  приложения в GUI харнеса не терял авторизацию.

## Автообновление (1.7.0)

При запуске Android-приложение проверяет
`https://dsh-mobile.lidogenerator.top/download/version.json`. Если там новее
`versionCode`, показывается диалог «Обновить»; APK скачивается в кэш,
проверяется по SHA-256 из `version.json` и открывается системный установщик
(тихая установка на Android невозможна). Если системе нужно разрешение
«Установка неизвестных приложений», приложение объясняет это и открывает
нужный экран настроек, а после возврата продолжает установку.

## Голос и доверенные источники (1.7.0)

Нативный рекордер `VoiceBridge` доступен странице харнеса только для адресов
сохранённых серверов: лаунчер передаёт их в `MobileBridge.setTrustedOrigins`.
Чужой сайт, открытый в WebView, микрофон не получит. Микрофон запрашивается
при первом использовании; запись ограничена 30 секундами, WAV уходит в
`remote.speech.transcribe` харнеса.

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
`top.lidogenerator.dshmobile`, minSdk 24, targetSdk 36. Установка на телефон:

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

Иконка и splash собраны из собственного знака Lidgen 360:

```sh
# assets/icon.png 1024×1024, assets/splash.png 2732×2732
pnpm exec capacitor-assets generate --android --ios
```

## Логотип

Знак Lidgen 360 — лаймовая «L» с орбитами. Логотип DeepSeek в приложении не
используется. Исходник знака: `Lidogenerator/design/logo-2026`.

| Файл | Назначение |
|---|---|
| `assets/icon.png` | 1024×1024 для `@capacitor/assets` |
| `assets/splash.png` | 2732×2732 для `@capacitor/assets` |
| `assets/logo-mark.png` | знак для README и документов |
| `public/logo-mark.png` | знак в launcher-интерфейсе |
| `assets/logo.svg`, `assets/logo-mark.svg` | векторные копии знака |

Иконки и splash собраны из мастера:

```sh
pnpm exec capacitor-assets generate --android --ios
```

## Спаривание по QR (только из приложения)

QR в панели — не ссылка, а payload `DSHMOBILE1:<base64url JSON>` с полями
`{v, code, origin, altOrigin?, challenge, expiresAt, name}`. Обычная камера/сканер
покажет только текст и подключить телефон не может: заявку подписывает ключ
устройства.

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

### Куда именно подключается приложение

Приложение не ходит «куда-то по умолчанию»: адрес даёт только владелец — сканом
QR, ручным вводом адреса (и токена `dsh web`) или из сохранённого списка.

Один харнес может жить на двух адресах: LAN (`http://192.168.x.x:3080`, быстро
дома) и публичный (`https://…`, работает откуда угодно). Код спаривания несёт оба:
`origin` — основной, `altOrigin` — резерв (см. `dsh-pair-access/docs/APP-PAIRING.md`).
В launcher обе записи лежат одной строкой, и при открытии приложение проверяет их
**параллельно** (`fetch(mode:'no-cors')`, таймаут 2,5 с):

- отвечают оба → открывается **LAN** (быстрее и не зависит от интернета);
- отвечает только публичный → открывается он (мобильный интернет, чужой Wi-Fi);
- не отвечает ни один → честная ошибка со списком адресов, без мёртвой страницы;
- ответивший адрес запоминается (`lastGood`) и пробуется первым при следующем запуске.

Если харнес вообще без публичного адреса (домашний ноутбук без туннеля), телефон
подключится к нему только в той же сети — это ограничение сети, а не приложения.

Проверка без телефона:

```sh
npm run check:pair    # протокол спаривания
npm run check:servers # выбор адреса: LAN/публичный/резерв
```

![Приложение после спаривания](docs/app-paired-device.png)

## Ограничения

- **Нет оффлайна** — это тонкий клиент, хост должен быть доступен.
- **HTTP — только для LAN-отладки**: Android-манифест разрешает cleartext,
  iOS — `NSAllowsLocalNetworking`. Для постоянной работы используйте HTTPS-туннель,
  иначе launch-token и cookie идут открытым текстом.
- **iOS**: сборка под устройство пока не выпущена; переход `dshmobile://settings`
  реализован в Android, на iOS меню сервера в приложении пока недоступно.
- Смена адреса хоста (новый туннель или домен) требует нового входа с токеном; сам список серверов меняется в «Настройках» приложения.
- Для установки на реальный iPhone нужна подпись (Apple Developer); CI собирает
  только симуляторную сборку.

## Нашли баг?

Если что-то не работает или ведёт себя странно, [создайте issue](https://github.com/lidgen360/dsh-mobile-lidgen360/issues/new?template=bug_report.md).
Приложите скриншот, версию приложения и Android, шаги до ошибки и текст ошибки или лог:
так починим быстрее. Идеи и вопросы тоже приветствуются в
[Issues](https://github.com/lidgen360/dsh-mobile-lidgen360/issues).

> Уязвимости и утечки ключей не в Issues, а приватно: [SECURITY.md](SECURITY.md).

## Что входит в Lidgen 360 DSH Mobile

| Компонент | Репозиторий | Что делает |
|---|---|---|
| Приложение | этот репозиторий | Android-клиент: вход, серверы, QR, обновление, голос |
| Телефонный экран | [dsh-mobile-ui](https://github.com/lidgen360/dsh-mobile-ui) | чаты, approvals, вложения, голос и канбан на телефоне |
| Доступ к серверу | [dsh-pair-access](https://github.com/lidgen360/dsh-pair-access) | спаривание по QR, скоупы, песочница, отзыв устройств |
| Консоль | [dsh-mobile-console](https://github.com/lidgen360/dsh-mobile-console) | устройства, бэкапы и сервер в подвале харнеса |

Установка на сервер одной командой и подробные шаги: [сайт](https://dsh-mobile.lidogenerator.top/#install),
[README плагина](https://github.com/lidgen360/dsh-pair-access#readme),
[RUNBOOK](https://github.com/lidgen360/dsh-pair-access/blob/main/docs/RUNBOOK.md).

## Сделано в Lidgen 360

[![Lidgen 360](assets/logo-mark.png)](https://lidogenerator.top/?utm_source=dsh-mobile&utm_medium=readme&utm_campaign=brand)

Lidgen 360 DSH Mobile развивает команда [Lidgen 360](https://lidogenerator.top/?utm_source=dsh-mobile&utm_medium=readme&utm_campaign=brand) —
сайты и лендинги, которые приносят клиентов.

## Лицензия

MIT © 2026 Lidgen 360 — см. [LICENSE](LICENSE).
