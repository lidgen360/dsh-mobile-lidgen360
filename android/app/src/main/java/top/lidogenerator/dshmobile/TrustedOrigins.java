package top.lidogenerator.dshmobile;

import java.net.URI;
import java.util.HashSet;
import java.util.Set;

/**
 * Origins allowed to use the native voice bridge. The launcher page fills this
 * list from the saved Harness addresses, so a foreign page opened in the
 * WebView cannot start a microphone recording.
 */
final class TrustedOrigins {
    private static final Set<String> origins = new HashSet<>();

    private TrustedOrigins() {}

    static void replace(Set<String> next) {
        synchronized (origins) {
            origins.clear();
            if (next == null) return;
            for (String value : next) {
                String origin = originOf(value);
                if (origin != null) origins.add(origin);
            }
        }
    }

    static boolean allows(String url) {
        String origin = originOf(url);
        if (origin == null) return false;
        synchronized (origins) {
            return origins.contains(origin);
        }
    }

    private static String originOf(String url) {
        if (url == null) return null;
        try {
            URI uri = new URI(url.trim());
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || host == null) return null;
            String authority = host.toLowerCase();
            if (uri.getPort() != -1) authority += ":" + uri.getPort();
            return scheme.toLowerCase() + "://" + authority;
        } catch (Exception ignored) {
            return null;
        }
    }
}
