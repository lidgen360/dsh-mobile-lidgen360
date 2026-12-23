package top.lidogenerator.dshmobile;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private VoiceBridge voiceBridge;
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AuthCookiePlugin.class);
        registerPlugin(DeepLinkPlugin.class);
        registerPlugin(MobileBridgePlugin.class);
        super.onCreate(savedInstanceState);
        WebView webView = getBridge().getWebView();
        voiceBridge = new VoiceBridge(this, webView);
        webView.addJavascriptInterface(voiceBridge, "DSHMobileVoice");
        AppUpdater.check(this);
    }

    @Override
    public void onResume() {
        super.onResume();
        AppUpdater.resume(this);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (voiceBridge != null) voiceBridge.onRequestPermissionsResult(requestCode, grantResults);
    }

    @Override
    public void onPause() {
        if (voiceBridge != null) voiceBridge.cancelFromLifecycle();
        super.onPause();
    }

    /**
     * A cold start or a system back to the app can deliver
     * {@code dshmobile://settings} (for example from the phone screen's Settings
     * menu). Open the launcher's settings view instead of the server chooser.
     */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent == null) return;
        Uri data = intent.getData();
        if (data == null || !"dshmobile".equals(data.getScheme()) || !"settings".equals(data.getHost())) return;
        if (getBridge() == null) return;
        WebView webView = getBridge().getWebView();
        String url = DeepLinkPlugin.settingsUrl(getBridge().getLocalUrl());
        webView.post(() -> webView.loadUrl(url));
    }
}
