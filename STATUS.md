# STATUS — DSH Mobile

Обновлено: 2026-11-11 07:50 (Europe/Moscow). Владелец: Илья.
Итог: **ПОЧТИ** — приложение собрано и проверено, но не опубликовано.
Корень оценки: [../STATUS.md](../STATUS.md)

## Что это

Мобильный клиент (Capacitor + WebView) к DeepSeek Harness: launcher, спаривание по QR, in-app browser, cookie на 30 дней. Хост остаётся на ноутбуке/сервере.

## Живые адреса (проверка 11.11)

| Что | Адрес | Код |
|---|---|---|
| Лендинг | https://dsh-mobile.lidogenerator.top/ | 200 |
| Установщик плагина | https://dsh-mobile.lidogenerator.top/install.sh | 200 |
| robots.txt | https://dsh-mobile.lidogenerator.top/robots.txt | 200 |

## Версии и артефакты

| Артефакт | Версия | Путь | Дата / размер |
|---|---|---|---|
| APK debug | 0.1.0 (`versionCode 1`) | `artifacts/dsh-mobile-debug.apk` | 10.11 18:34 / 28,7 МБ |
| APK release | 0.1.0 (`versionCode 1`) | `artifacts/dsh-mobile-release.apk` | 10.11 20:32 / 26,3 МБ |
| Keystore | — | `keystore/` | в git не попадает (`.gitignore`) — правильно |
| Плагин `dsh-pair-access` | 0.1.4 | `../dsh-pair-access` | 10.11; на сайте раздаётся 0.1.3; правки 0.1.4 **не закоммичены** (`src/policy.js`, `package.json`) |

Git: ветка `main`, HEAD `150d16c` (2026-11-10), **remote отсутствует**, рабочее дерево чистое.

## Готово

- [x] Android-сборка (debug + подписанный release), keystore и `keystore.properties` в `.gitignore`
- [x] CI-workflows `android.yml` и `ios.yml` в `.github/workflows/`
- [x] README на 204 строки: сборка, туннель, SameSite=Lax, hotfix установленного `dsh`
- [x] Проверено на эмуляторе Pixel 7 (Android 16): установка, launcher, token-exchange, GUI
- [x] Лендинг живой, деплой `dsh-mobile-site/deploy.sh` с проверкой кодов ответа
- [x] Брендинг: логотип-кит, иконки, сплэши

## Не готово до сдачи (P0)

- [ ] **Опубликовать APK**: положить `dsh-mobile-release.apk` на `dsh-mobile.lidogenerator.top` (`/download/…`), рядом `sha256`, версия и дата
- [ ] **Кнопка «Скачать APK»** на лендинге (сейчас CTA ведёт на `#how`, файла нет)
- [ ] **Git-репозиторий и remote**: создать репозиторий, запушить `main`, добавить описание и сайт в About
- [ ] **Релиз**: тег `v0.1.0` + APK в ассетах (если D5 = GitHub Release)
- [ ] **Синхронизировать плагин**: `dist/` сайта = 0.1.3, локально 0.1.4 — обновить и перепроверить `install.sh`

## Техдолг (P1)

- [ ] iOS-сборка (нужен Apple Developer; CI собирает только симулятор)
- [ ] Аналитика на лендинге, UTM на ссылках на `lidogenerator.top`
- [ ] 404 на поддомене (сейчас любой путь отдаёт `index.html`, как на главном сайте)
- [ ] Развести в README «приложение» и «плагин доступа» — сейчас инструкции перемешаны
- [ ] Обновить скриншоты после последних правок UI
- [ ] `dsh-mobile-site`: в `dist/` три неотслеживаемых/изменённых tarball (0.1.2, 0.1.3, `dsh-pair-access.tgz`) — решить: коммитить артефакты или добавить `dist/` в `.gitignore`

## Риски

- Cookie привязан к authority: смена туннеля/домена = повторный вход. На лендинге это сказано, в приложении — нет.
- APK не в git (`artifacts/` в `.gitignore`) — единственная копия на этом ноутбуке. Публикация в релизе снимает риск.

## Следующее действие

1. Решить D5 (где публикуем APK) — по умолчанию: сайт + GitHub Release.
2. Выложить APK и кнопку «Скачать»; проверить скачивание и установку с телефона.
3. Создать репозиторий и релиз `v0.1.0`.

## Как проверять

```bash
curl -sI https://dsh-mobile.lidogenerator.top/download/dsh-mobile-0.1.0.apk   # 200 + размер
adb install -r dsh-mobile-0.1.0.apk                                           # установка
```

DoD: [../STATUS.md](../STATUS.md) → «Чек-лист сдачи».
