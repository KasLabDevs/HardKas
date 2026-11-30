package io.hardkas.wallet;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Map;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public final class MainActivity extends Activity {
    private static final String ASSET_ORIGIN = "https://appassets.androidplatform.net";
    private static final String KEYSTORE_ALIAS = "hardkas_pocket_aes_v1";
    private static final String PREFS_NAME = "hardkas_pocket_secure_prefs";

    private WebView webView;
    private String pendingDeepLink = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window win = getWindow();
        win.setStatusBarColor(Color.parseColor("#060D11"));
        win.setNavigationBarColor(Color.parseColor("#060D11"));
        View decor = win.getDecorView();
        decor.setBackgroundColor(Color.parseColor("#060D11"));
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController ctrl = win.getInsetsController();
            if (ctrl != null) {
                ctrl.setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS);
            }
        }

        captureDeepLink(getIntent());

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#060D11"));
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(
                    insets.getSystemWindowInsetLeft(),
                    insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(),
                    insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });

        WebView.setWebContentsDebuggingEnabled(true);
        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#060D11"));

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        webView.addJavascriptInterface(new KaspaNativeBridge(this), "KaspaAndroid");
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                Log.i("HardKASPocket", cm.message());
                return true;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if ("https".equalsIgnoreCase(url.getScheme())
                        && "appassets.androidplatform.net".equalsIgnoreCase(url.getHost())) {
                    String path = url.getPath();
                    if (path == null || "/".equals(path) || path.isEmpty()) {
                        path = "/index.html";
                    }
                    String clean = path.startsWith("/") ? path.substring(1) : path;
                    if (clean.contains("..")) {
                        return null;
                    }
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Access-Control-Allow-Origin", ASSET_ORIGIN);
                    headers.put("Cache-Control", "no-store");
                    try {
                        InputStream stream = getAssets().open("www/" + clean);
                        return new WebResourceResponse(mimeTypeOf(clean), "UTF-8", 200, "OK", headers, stream);
                    } catch (IOException ignored) {
                        byte[] msg = ("Not Found: " + clean).getBytes(StandardCharsets.UTF_8);
                        return new WebResourceResponse(
                                "text/plain",
                                "UTF-8",
                                404,
                                "Not Found",
                                headers,
                                new ByteArrayInputStream(msg));
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }
        });

        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        webView.loadUrl(ASSET_ORIGIN + "/index.html");
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureDeepLink(intent);
        if (webView != null && !pendingDeepLink.isEmpty()) {
            String quoted = JSONObject.quote(pendingDeepLink);
            pendingDeepLink = "";
            webView.post(() -> webView.evaluateJavascript(
                    "window.__hardkasDeepLinkHandler && window.__hardkasDeepLinkHandler(" + quoted + ");",
                    null));
        }
    }

    private void captureDeepLink(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data != null) {
            pendingDeepLink = data.toString();
        }
    }

    private static String mimeTypeOf(String filename) {
        if (filename.endsWith(".html")) return "text/html";
        if (filename.endsWith(".js")) return "application/javascript";
        if (filename.endsWith(".css")) return "text/css";
        if (filename.endsWith(".svg")) return "image/svg+xml";
        if (filename.endsWith(".json")) return "application/json";
        return "application/octet-stream";
    }

    private SecretKey getOrCreateKeystoreKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        KeyStore.Entry entry = ks.getEntry(KEYSTORE_ALIAS, null);
        if (entry instanceof KeyStore.SecretKeyEntry) {
            return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(new KeyGenParameterSpec.Builder(
                KEYSTORE_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return kg.generateKey();
    }

    public final class KaspaNativeBridge {
        private final Context ctx;
        private final SecureRandom rng = new SecureRandom();

        KaspaNativeBridge(Context ctx) {
            this.ctx = ctx.getApplicationContext();
        }

        @JavascriptInterface
        public String getDeviceInfo() {
            try {
                JSONObject obj = new JSONObject();
                obj.put("manufacturer", Build.MANUFACTURER);
                obj.put("model", Build.MODEL);
                obj.put("sdkInt", Build.VERSION.SDK_INT);
                obj.put("release", Build.VERSION.RELEASE);
                obj.put("packageName", ctx.getPackageName());
                obj.put("keystore", "AndroidKeyStore AES-256-GCM");
                return obj.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public boolean saveSecure(String key, String value) {
            if (key == null || value == null) return false;
            try {
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKeystoreKey());
                byte[] iv = cipher.getIV();
                byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
                String encoded = Base64.encodeToString(iv, Base64.NO_WRAP)
                        + ":" + Base64.encodeToString(encrypted, Base64.NO_WRAP);
                SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
                return prefs.edit().putString(key, encoded).commit();
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public String loadSecure(String key) {
            if (key == null) return "";
            try {
                SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
                String raw = prefs.getString(key, "");
                if (raw == null || !raw.contains(":")) return "";
                String[] parts = raw.split(":", 2);
                byte[] iv = Base64.decode(parts[0], Base64.NO_WRAP);
                byte[] ciphertext = Base64.decode(parts[1], Base64.NO_WRAP);
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, getOrCreateKeystoreKey(), new GCMParameterSpec(128, iv));
                return new String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8);
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean clearSecure(String key) {
            SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            return prefs.edit().remove(key).commit();
        }

        @JavascriptInterface
        public void copyText(String label, String text) {
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(ClipData.newPlainText(label == null ? "Kaspa" : label, text));
            }
            showToast((label == null ? "Copied" : label + " copied"));
        }

        @JavascriptInterface
        public void showToast(String msg) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
        }

        @JavascriptInterface
        public String randomHex(int byteCount) {
            int n = Math.max(1, Math.min(byteCount, 128));
            byte[] buf = new byte[n];
            rng.nextBytes(buf);
            StringBuilder sb = new StringBuilder(n * 2);
            for (byte b : buf) {
                sb.append(Character.forDigit((b >>> 4) & 0x0f, 16));
                sb.append(Character.forDigit(b & 0x0f, 16));
            }
            return sb.toString();
        }

        @JavascriptInterface
        public String consumePendingDeepLink() {
            String out = pendingDeepLink;
            pendingDeepLink = "";
            return out == null ? "" : out;
        }
    }
}
