# Ключ подписи Android

`dsh-mobile-release.jks` — ключ подписи release-сборки, `keystore.properties` — пароли к нему.
**Не коммитить и не терять**: без этого файла обновления приложения поверх установленного
невозможно (Android отвергнет APK с другой подписью). Сделайте резервную копию в менеджере
секретов.

Сборка release:

```bash
pnpm android:release     # build + cap sync + gradlew assembleRelease
```

APK: `artifacts/dsh-mobile-release.apk`.
