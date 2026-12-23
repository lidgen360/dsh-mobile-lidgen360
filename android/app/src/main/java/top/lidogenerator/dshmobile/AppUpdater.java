package top.lidogenerator.dshmobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;
import android.widget.Toast;

import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/**
 * Checks the public release feed at launch and offers to install a newer APK.
 * Android never installs silently for a sideloaded app, so the user confirms in
 * the system installer. The download is checked against the published SHA-256.
 */
final class AppUpdater {
    static final String VERSION_URL = "https://dsh-mobile.lidogenerator.top/download/version.json";
    private static final String APK_URL = "https://dsh-mobile.lidogenerator.top/download/dsh-mobile-release.apk";

    private static File pendingApk;

    private AppUpdater() {}

    static void check(Activity activity) {
        new Thread(() -> {
            try {
                JSONObject latest = fetchJson(VERSION_URL);
                long latestCode = latest.optLong("versionCode", 0L);
                String latestName = latest.optString("version", "");
                long currentCode = currentVersionCode(activity);
                Log.i("DSHMobileUpdate", "latest=" + latestCode + " current=" + currentCode);
                if (latestCode <= currentCode) return;
                final String apkUrl = APK_URL;
                final String sha256 = latest.optString("sha256", "");
                activity.runOnUiThread(() -> prompt(activity, latestName, apkUrl, sha256, latestCode));
            } catch (Exception error) {
                // An update check is best-effort; a missing network must not block launch.
                Log.w("DSHMobileUpdate", "check failed", error);
            }
        }, "dsh-mobile-update-check").start();
    }

    /** After the user grants "install unknown apps", continue the postponed install. */
    static void resume(Activity activity) {
        File apk = pendingApk;
        if (apk == null || !apk.isFile()) return;
        if (!canInstall(activity)) return;
        pendingApk = null;
        install(activity, apk);
    }

    private static long currentVersionCode(Activity activity) {
        try {
            PackageInfo info = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
            return PackageInfoCompat.getLongVersionCode(info);
        } catch (Exception error) {
            return 0L;
        }
    }

    private static void prompt(Activity activity, String version, String apkUrl, String sha256, long versionCode) {
        if (activity.isFinishing()) return;
        String title = version.isEmpty() ? "Обновление Lidgen 360 DSH Mobile" : "Lidgen 360 DSH Mobile " + version;
        new AlertDialog.Builder(activity)
                .setTitle(title)
                .setMessage("Вышла новая версия приложения. Обновить сейчас?")
                .setNegativeButton("Позже", null)
                .setPositiveButton("Обновить", (dialog, which) -> download(activity, apkUrl, sha256, versionCode))
                .show();
    }

    private static void download(Activity activity, String apkUrl, String sha256, long versionCode) {
        toast(activity, "Загружаю обновление…");
        new Thread(() -> {
            File directory = new File(activity.getCacheDir(), "updates");
            File target = new File(directory, "dsh-mobile-" + versionCode + ".apk");
            try {
                if (!directory.isDirectory() && !directory.mkdirs()) throw new Exception("cache directory is unavailable");
                HttpURLConnection connection = (HttpURLConnection) new URL(apkUrl).openConnection();
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(60000);
                connection.setInstanceFollowRedirects(true);
                connection.setRequestProperty("User-Agent", "DSH-Mobile-Updater");
                if (connection.getResponseCode() < 200 || connection.getResponseCode() >= 300) {
                    throw new Exception("HTTP " + connection.getResponseCode());
                }
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                try (InputStream input = connection.getInputStream();
                     OutputStream output = new FileOutputStream(target)) {
                    byte[] buffer = new byte[64 * 1024];
                    int read;
                    while ((read = input.read(buffer)) > 0) {
                        output.write(buffer, 0, read);
                        digest.update(buffer, 0, read);
                    }
                } finally {
                    connection.disconnect();
                }
                String actual = hex(digest.digest());
                if (sha256 != null && !sha256.isEmpty() && !sha256.equalsIgnoreCase(actual)) {
                    //noinspection ResultOfMethodCallIgnored
                    target.delete();
                    throw new Exception("SHA-256 mismatch");
                }
                activity.runOnUiThread(() -> {
                    if (canInstall(activity)) {
                        install(activity, target);
                    } else {
                        pendingApk = target;
                        new AlertDialog.Builder(activity)
                                .setTitle("Разрешите обновление")
                                .setMessage("Android просит разрешить установку обновлений из этого приложения. Откройте настройки, включите разрешение и вернитесь в Lidgen 360 DSH Mobile.")
                                .setNegativeButton("Отмена", null)
                                .setPositiveButton("Открыть настройки", (dialog, which) -> {
                                    Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                            Uri.parse("package:" + activity.getPackageName()));
                                    activity.startActivity(intent);
                                })
                                .show();
                    }
                });
            } catch (Exception error) {
                Log.w("DSHMobileUpdate", "download failed", error);
                if (target.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    target.delete();
                }
                toast(activity, "Не удалось загрузить обновление: " + error.getMessage());
            }
        }, "dsh-mobile-update-download").start();
    }

    private static boolean canInstall(Activity activity) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        return activity.getPackageManager().canRequestPackageInstalls();
    }

    private static void install(Activity activity, File apk) {
        try {
            Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", apk);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.startActivity(intent);
        } catch (Exception error) {
            toast(activity, "Не удалось открыть установщик: " + error.getMessage());
        }
    }

    private static JSONObject fetchJson(String address) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
        connection.setConnectTimeout(10000);
        connection.setReadTimeout(10000);
        connection.setRequestProperty("User-Agent", "DSH-Mobile-Updater");
        connection.setRequestProperty("Cache-Control", "no-cache");
        try {
            if (connection.getResponseCode() < 200 || connection.getResponseCode() >= 300) {
                throw new Exception("HTTP " + connection.getResponseCode());
            }
            try (InputStream input = connection.getInputStream()) {
                byte[] buffer = new byte[8192];
                java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream();
                int read;
                while ((read = input.read(buffer)) > 0) output.write(buffer, 0, read);
                return new JSONObject(new String(output.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally {
            connection.disconnect();
        }
    }

    private static String hex(byte[] bytes) {
        StringBuilder builder = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) builder.append(String.format("%02x", value));
        return builder.toString();
    }

    private static void toast(Activity activity, String text) {
        activity.runOnUiThread(() -> Toast.makeText(activity, text, Toast.LENGTH_SHORT).show());
    }
}
