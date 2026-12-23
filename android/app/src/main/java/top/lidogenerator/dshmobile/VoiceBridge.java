package top.lidogenerator.dshmobile;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;

/**
 * Microphone recorder for the phone screen. The Harness page is a remote origin,
 * so Capacitor's own bridge is not injected there; this object is exposed to the
 * WebView as a small JavaScript interface instead. The launcher's trusted
 * origins gate keeps it unavailable to foreign pages.
 */
final class VoiceBridge {
    private static final int SAMPLE_RATE = 16000;
    private static final int CHANNEL = AudioFormat.CHANNEL_IN_MONO;
    private static final int ENCODING = AudioFormat.ENCODING_PCM_16BIT;
    private static final int REQUEST_AUDIO = 7711;

    private final Activity activity;
    private final WebView webView;
    private final Object lock = new Object();
    private AudioRecord recorder;
    private Thread reader;
    private ByteArrayOutputStream pcm;
    private volatile boolean recording;
    private boolean pendingStart;

    VoiceBridge(Activity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
    }

    @JavascriptInterface
    public void start() {
        activity.runOnUiThread(this::begin);
    }

    @JavascriptInterface
    public void stop() {
        activity.runOnUiThread(() -> finish(true));
    }

    @JavascriptInterface
    public void cancel() {
        activity.runOnUiThread(() -> finish(false));
    }

    private void begin() {
        // The app WebView can load an arbitrary allowed navigation; only the
        // configured Harness origins may use the microphone.
        if (!TrustedOrigins.allows(webView.getUrl())) {
            send("error", "origin not trusted");
            return;
        }
        synchronized (lock) {
            if (recording || recorder != null) return;
        }
        if (ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            pendingStart = true;
            send("permission", "");
            ActivityCompat.requestPermissions(activity, new String[]{Manifest.permission.RECORD_AUDIO}, REQUEST_AUDIO);
            return;
        }
        startRecorder();
    }

    private void startRecorder() {
        int min = AudioRecord.getMinBufferSize(SAMPLE_RATE, CHANNEL, ENCODING);
        if (min <= 0) {
            send("error", "audio buffer unavailable");
            return;
        }
        int bufferSize = Math.max(min * 2, 3200);
        AudioRecord record;
        try {
            record = new AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE, CHANNEL, ENCODING, bufferSize);
        } catch (RuntimeException error) {
            send("error", error.getMessage() == null ? "recorder unavailable" : error.getMessage());
            return;
        }
        if (record.getState() != AudioRecord.STATE_INITIALIZED) {
            record.release();
            send("error", "recorder not initialized");
            return;
        }
        synchronized (lock) {
            recorder = record;
            pcm = new ByteArrayOutputStream();
            recording = true;
        }
        try {
            record.startRecording();
        } catch (RuntimeException error) {
            synchronized (lock) {
                recording = false;
                recorder = null;
                pcm = null;
            }
            record.release();
            send("error", error.getMessage() == null ? "recording could not start" : error.getMessage());
            return;
        }
        reader = new Thread(() -> {
            byte[] buffer = new byte[bufferSize];
            while (true) {
                synchronized (lock) {
                    if (!recording) break;
                }
                int read = record.read(buffer, 0, buffer.length);
                if (read > 0) {
                    synchronized (lock) {
                        if (pcm != null) pcm.write(buffer, 0, read);
                    }
                } else if (read < 0) {
                    break;
                }
            }
        }, "dsh-mobile-voice");
        reader.start();
        send("started", "");
    }

    private void finish(boolean deliverAudio) {
        AudioRecord record;
        Thread thread;
        synchronized (lock) {
            record = recorder;
            thread = reader;
            if (record == null) {
                if (deliverAudio) send("error", "not recording");
                return;
            }
            recording = false;
            recorder = null;
            reader = null;
        }
        try { record.stop(); } catch (Exception ignored) { /* already stopped */ }
        if (thread != null) {
            try { thread.join(1000); } catch (InterruptedException error) { Thread.currentThread().interrupt(); }
        }
        try { record.release(); } catch (Exception ignored) { /* already released */ }
        byte[] raw;
        synchronized (lock) {
            raw = pcm == null ? new byte[0] : pcm.toByteArray();
            pcm = null;
        }
        if (!deliverAudio) return;
        if (raw.length == 0) {
            send("error", "empty recording");
            return;
        }
        sendAudio(Base64.encodeToString(wavOf(raw), Base64.NO_WRAP));
    }

    /** MainActivity forwards the runtime permission result here. */
    void onRequestPermissionsResult(int requestCode, int[] grantResults) {
        if (requestCode != REQUEST_AUDIO) return;
        boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        boolean shouldStart = pendingStart;
        pendingStart = false;
        if (granted) {
            if (shouldStart) startRecorder();
        } else {
            send("error", "permission denied");
        }
    }

    /** Backgrounding the app must never keep the microphone open. A pending
     * permission prompt is not a recording yet; keep the request so granting it
     * can still start the take. */
    void cancelFromLifecycle() {
        activity.runOnUiThread(() -> finish(false));
    }

    private void send(String type, String message) {
        try {
            JSONObject event = new JSONObject();
            event.put("type", type);
            if (message != null && !message.isEmpty()) event.put("message", message);
            emit(event);
        } catch (Exception ignored) { /* nothing sensible to do */ }
    }

    private void sendAudio(String base64) {
        try {
            JSONObject event = new JSONObject();
            event.put("type", "audio");
            event.put("audioBase64", base64);
            emit(event);
        } catch (Exception ignored) { /* nothing sensible to do */ }
    }

    private void emit(JSONObject event) {
        final String script = "window.__dshmVoiceEvent && window.__dshmVoiceEvent(" + event.toString() + ")";
        webView.post(() -> webView.evaluateJavascript(script, null));
    }

    private static byte[] wavOf(byte[] pcm) {
        int dataLength = pcm.length;
        ByteBuffer buffer = ByteBuffer.allocate(44 + dataLength).order(ByteOrder.LITTLE_ENDIAN);
        buffer.put("RIFF".getBytes(StandardCharsets.US_ASCII));
        buffer.putInt(36 + dataLength);
        buffer.put("WAVE".getBytes(StandardCharsets.US_ASCII));
        buffer.put("fmt ".getBytes(StandardCharsets.US_ASCII));
        buffer.putInt(16);
        buffer.putShort((short) 1);
        buffer.putShort((short) 1);
        buffer.putInt(SAMPLE_RATE);
        buffer.putInt(SAMPLE_RATE * 2);
        buffer.putShort((short) 2);
        buffer.putShort((short) 16);
        buffer.put("data".getBytes(StandardCharsets.US_ASCII));
        buffer.putInt(dataLength);
        buffer.put(pcm);
        return buffer.array();
    }
}
