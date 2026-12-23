package top.lidogenerator.dshmobile;

import android.net.Uri;
import android.webkit.WebView;

import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * In-app settings link.
 *
 * The phone screen (dsh-mobile-ui) offers «Настройки» → «Сменить сервер». That
 * page is served by the Harness origin, not by the app, so it navigates to
 * {@code dshmobile://settings}. Capacitor would treat this as a normal URL
 * (allowNavigation '*' matches every host), so the link never reaches Android.
 * This plugin intercepts it first and loads the launcher's settings view.
 */
@CapacitorPlugin(name = "DeepLink")
public class DeepLinkPlugin extends Plugin {

    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        if (url == null || !"dshmobile".equals(url.getScheme())) return null;
        if (!"settings".equals(url.getHost())) return null;
        WebView webView = getBridge().getWebView();
        webView.post(() -> webView.loadUrl(settingsUrl()));
        return true;
    }

    /** The launcher is served at the app's local origin; settings is one query away. */
    static String settingsUrl(String base) {
        return (base.endsWith("/") ? base : base + "/") + "?view=settings";
    }

    private String settingsUrl() {
        return settingsUrl(getBridge().getLocalUrl());
    }
}
