package top.lidogenerator.dshmobile;

import android.webkit.CookieManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Обменивает одноразовый token-URL на cookie сессии и кладёт её в WebView.
 *
 * Зачем: в WebView запрос с ?token= получает 303, но cookie из ответа ещё не видна
 * следующему запросу (гонка Android WebView) — сервер отвечает 401. Здесь запрос
 * делается нативно, Set-Cookie забирается заголовками и пишется в CookieManager
 * до того, как WebView откроет GUI. Проверено на Android 13.
 */
@CapacitorPlugin(name = "AuthCookie")
public class AuthCookiePlugin extends Plugin {

    @PluginMethod
    public void exchange(PluginCall call) {
        String rawUrl = call.getString("url");
        if (rawUrl == null || rawUrl.isEmpty()) {
            call.reject("url is required");
            return;
        }
        new Thread(() -> {
            try {
                URL url = new URL(rawUrl);
                String origin = url.getProtocol() + "://" + url.getAuthority();
                List<String> cookies = fetchSetCookies(rawUrl);
                if (cookies.isEmpty()) {
                    call.reject("no set-cookie in response");
                    return;
                }
                CookieManager manager = CookieManager.getInstance();
                manager.setAcceptCookie(true);
                // Full Set-Cookie (Max-Age/Expires/Path/SameSite), not just name=value:
                // stripping the attributes turned a 30-day login into a session cookie
                // that died with the process, so the next launch asked for a token again.
                // The Harness marks its cookie SameSite=Strict; a WebView navigation from
                // the app's local launcher page counts as cross-site and would not send it,
                // so the device cookie is relaxed to Lax (the server-side hotfix does the
                // same for browser logins).
                for (String cookie : cookies) manager.setCookie(origin + "/", relaxSameSite(cookie));
                manager.flush();
                JSObject result = new JSObject();
                result.put("ok", true);
                result.put("origin", origin);
                call.resolve(result);
            } catch (IOException | RuntimeException error) {
                call.reject("auth failed: " + error.getMessage());
            }
        }).start();
    }

    /** Keep the 30-day lifetime, but let the app's own navigation carry the cookie. */
    static String relaxSameSite(String cookie) {
        return cookie.replaceAll("(?i);\\s*SameSite=Strict", "; SameSite=Lax");
    }

    /** Один GET с ручным разбором Set-Cookie: followRedirects=false, читаем 3xx/200. */
    private List<String> fetchSetCookies(String rawUrl) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(rawUrl).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(8000);
        connection.setReadTimeout(8000);
        connection.setRequestProperty("User-Agent", "DSH-Mobile");
        int code = connection.getResponseCode();
        if (code < 200 || code >= 400) {
            throw new IOException("unexpected status " + code);
        }
        Map<String, List<String>> headers = connection.getHeaderFields();
        List<String> cookies = new ArrayList<>();
        for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
            String name = entry.getKey();
            if (name == null || !name.equalsIgnoreCase("Set-Cookie")) continue;
            for (String value : entry.getValue()) {
                if (value != null && !value.trim().isEmpty()) cookies.add(value.trim());
            }
        }
        return cookies;
    }
}
