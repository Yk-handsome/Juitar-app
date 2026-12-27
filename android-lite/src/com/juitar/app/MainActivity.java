package com.juitar.app;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebChromeClient.FileChooserParams;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

public final class MainActivity extends Activity {
    private WebView webView;
    private ValueCallback<Uri[]> fileChooserCallback;
    private static final int FILE_CHOOSER_REQUEST = 7107;
    private static final int EXPORT_DOCUMENT_REQUEST = 7108;
    private ServerSocket server;
    private Thread serverThread;
    private final List<byte[]> incomingBytes = new ArrayList<>();
    private final List<String> incomingNames = new ArrayList<>();
    private final List<String> incomingMimes = new ArrayList<>();
    private byte[] pendingExportBytes = null;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        WebView.setWebContentsDebuggingEnabled(true);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        // Keep adjustResize working cleanly when soft keyboard expands (avoid FLAG_FULLSCREEN)
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            getWindow().setStatusBarColor(0xFFFFFDF8);
            getWindow().setNavigationBarColor(0xFFFFFDF8);
        }
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFFFFFDF8);
        webView = new WebView(this);
        root.addView(webView, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ));
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                Insets ime = insets.getInsets(WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
                return WindowInsets.CONSUMED;
            }
            view.setPadding(
                insets.getSystemWindowInsetLeft(),
                insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(),
                insets.getSystemWindowInsetBottom()
            );
            return insets.consumeSystemWindowInsets();
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String host = request.getUrl().getHost();
                String path = request.getUrl().getPath();
                if ("appassets.androidplatform.net".equals(host) && path != null && path.startsWith("/assets/")) {
                    return assetResponse(path.substring("/assets/".length()));
                }
                return super.shouldInterceptRequest(view, request);
            }
            @Override public void onPageFinished(WebView view, String url) {
                Log.i("JuitarWeb", "page=" + url);
                view.evaluateJavascript("window.dispatchEvent(new Event('android-incoming-file'))", null);
            }
            @Override public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                Log.e("JuitarWeb", errorCode + " " + description + " " + failingUrl);
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage message) {
                Log.i("JuitarWeb", message.message() + " @" + message.sourceId() + ":" + message.lineNumber());
                return true;
            }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileChooserCallback != null) fileChooserCallback.onReceiveValue(null);
                fileChooserCallback = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST);
                    return true;
                } catch (Exception error) {
                    Log.e("JuitarWeb", "file chooser=" + error);
                    fileChooserCallback = null;
                    return false;
                }
            }
        });
        prepareIncomingFile(getIntent());
        webView.addJavascriptInterface(new IncomingFileBridge(), "JuitarAndroid");
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(true);
        settings.setAllowUniversalAccessFromFileURLs(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        webView.setBackgroundColor(0xFFFFFDF8);
        webView.loadUrl("https://appassets.androidplatform.net/assets/dist/index.html");
        setContentView(root);
        root.post(() -> {
            try {
                if (Build.VERSION.SDK_INT >= 30) {
                    WindowInsetsController controller = getWindow().getInsetsController();
                    if (controller != null) {
                        controller.setSystemBarsAppearance(
                            WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
                            WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
                        );
                    }
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    View decor = getWindow().getDecorView();
                    decor.setSystemUiVisibility(decor.getSystemUiVisibility() | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
                }
                root.requestApplyInsets();
            } catch (Exception ignored) { }
        });
    }

    private void prepareIncomingFile(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            incomingBytes.clear(); incomingNames.clear(); incomingMimes.clear();
            if (intent.getClipData() != null && intent.getClipData().getItemCount() > 0) {
                for (int i = 0; i < intent.getClipData().getItemCount(); i++) {
                    Uri item = intent.getClipData().getItemAt(i).getUri();
                    if (item != null) readIncomingUri(item);
                }
            } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
                ArrayList<Uri> uris = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (uris != null) for (Uri item : uris) if (item != null) readIncomingUri(item);
            } else {
                Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (uri != null) readIncomingUri(uri);
            }
            return;
        }
        Uri uri = intent.getData();
        if (uri == null || !Intent.ACTION_VIEW.equals(action)) return;
        incomingBytes.clear(); incomingNames.clear(); incomingMimes.clear();
        readIncomingUri(uri);
    }

    private String inferMimeFromName(String name, String detected) {
        if (detected != null && !detected.isEmpty() && !"application/octet-stream".equals(detected)) return detected;
        String lower = name == null ? "" : name.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".pdf")) return "application/pdf";
        if (lower.endsWith(".musicxml") || lower.endsWith(".xml")) return "application/xml";
        if (lower.endsWith(".atex") || lower.endsWith(".alphatex")) return "text/x-alphatex";
        return "application/octet-stream";
    }

    private void readIncomingUri(Uri uri) {
        try {
            InputStream input = null;
            try {
                input = getContentResolver().openInputStream(uri);
            } catch (Exception resolverErr) {
                if ("file".equalsIgnoreCase(uri.getScheme()) && uri.getPath() != null) {
                    input = new FileInputStream(new File(uri.getPath()));
                } else {
                    throw resolverErr;
                }
            }
            if (input == null) return;
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) buffer.write(chunk, 0, count);
            input.close();
            incomingBytes.add(buffer.toByteArray());

            String name = null;
            try {
                Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
                if (cursor != null) {
                    if (cursor.moveToFirst()) name = cursor.getString(0);
                    cursor.close();
                }
            } catch (Exception ignored) { }
            if (name == null || name.isEmpty()) {
                String seg = uri.getLastPathSegment();
                if (seg != null && !seg.isEmpty()) {
                    int slash = seg.lastIndexOf('/');
                    name = slash >= 0 ? seg.substring(slash + 1) : seg;
                }
            }
            if (name == null || name.isEmpty()) name = "imported-score";
            incomingNames.add(name);
            String detectedMime = null;
            try { detectedMime = getContentResolver().getType(uri); } catch (Exception ignored) { }
            incomingMimes.add(inferMimeFromName(name, detectedMime));
            Log.i("JuitarWeb", "incoming=" + incomingNames.get(incomingNames.size() - 1) + " bytes=" + incomingBytes.get(incomingBytes.size() - 1).length);
        } catch (Exception error) { Log.e("JuitarWeb", "incoming file=" + error); }
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        prepareIncomingFile(intent);
        if (webView != null) webView.evaluateJavascript("window.dispatchEvent(new Event('android-incoming-file'))", null);
    }

    private void dispatchExportResult(String status, String message) {
        if (webView == null) return;
        String safeMsg = message == null ? "" : message.replace("\\", "\\\\").replace("'", "\\'").replace("\n", " ");
        String js = "window.dispatchEvent(new CustomEvent('android-export-result',{detail:{status:'" + status + "',message:'" + safeMsg + "'}}))";
        runOnUiThread(() -> webView.evaluateJavascript(js, null));
    }

    private final class IncomingFileBridge {
        @JavascriptInterface public void setKeepScreenOn(boolean enabled) {
            runOnUiThread(() -> {
                if (enabled) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }
        @JavascriptInterface public boolean isKeepScreenOn() {
            return (getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0;
        }
        @JavascriptInterface public int incomingCount() { return incomingBytes.size(); }
        @JavascriptInterface public String incomingBase64At(int index) { return index >= 0 && index < incomingBytes.size() ? Base64.encodeToString(incomingBytes.get(index), Base64.NO_WRAP) : ""; }
        @JavascriptInterface public String incomingNameAt(int index) { return index >= 0 && index < incomingNames.size() ? incomingNames.get(index) : "imported-score"; }
        @JavascriptInterface public String incomingMimeAt(int index) { return index >= 0 && index < incomingMimes.size() ? incomingMimes.get(index) : "application/octet-stream"; }
        @JavascriptInterface public void consumeIncomingFile() { incomingBytes.clear(); incomingNames.clear(); incomingMimes.clear(); }
        @JavascriptInterface public boolean exportFile(String filename, String mimeType, String base64Data) {
            try {
                pendingExportBytes = Base64.decode(base64Data, Base64.DEFAULT);
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(mimeType == null || mimeType.isEmpty() ? "application/zip" : mimeType);
                intent.putExtra(Intent.EXTRA_TITLE, filename == null || filename.isEmpty() ? "juitar-backup.zip" : filename);
                runOnUiThread(() -> startActivityForResult(intent, EXPORT_DOCUMENT_REQUEST));
                return true;
            } catch (Exception error) {
                pendingExportBytes = null;
                Log.e("JuitarWeb", "export init=" + error);
                dispatchExportResult("error", error.getMessage());
                return false;
            }
        }
    }

    private WebResourceResponse assetResponse(String path) {
        try {
            String type = contentType(path);
            InputStream input = getAssets().open(path);
            String encoding = (type.startsWith("text/") || type.contains("javascript") || type.contains("xml") || type.contains("json")) ? "UTF-8" : null;
            return new WebResourceResponse(type, encoding, input);
        } catch (IOException error) {
            Log.e("JuitarWeb", "asset=" + path + " " + error);
            return null;
        }
    }

    private void startAssetServer() {
        serverThread = new Thread(() -> {
            try {
                server = new ServerSocket(8765);
                while (!server.isClosed()) handle(server.accept());
            } catch (IOException error) { Log.e("JuitarWeb", "server=" + error); }
        }, "juitar-asset-server");
        serverThread.setDaemon(true);
        serverThread.start();
    }

    private void handle(Socket socket) {
        try (Socket s = socket) {
            BufferedReader reader = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.US_ASCII));
            String request = reader.readLine();
            if (request == null) return;
            String[] parts = request.split(" ");
            String path = parts.length > 1 ? URLDecoder.decode(parts[1], "UTF-8") : "/dist/index.html";
            Log.i("JuitarWeb", "request=" + request + " path=" + path);
            String headerLine;
            while ((headerLine = reader.readLine()) != null && !headerLine.isEmpty()) { }
            if (path.contains("..")) { writeResponse(s, 403, "text/plain", new byte[0]); return; }
            String assetPath = path.startsWith("/") ? path.substring(1) : path;
            try (InputStream input = getAssets().open(assetPath)) {
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                byte[] chunk = new byte[8192]; int count;
                while ((count = input.read(chunk)) != -1) buffer.write(chunk, 0, count);
                byte[] data = buffer.toByteArray();
                writeResponse(s, 200, contentType(assetPath), data);
            } catch (IOException error) { writeResponse(s, 404, "text/plain", error.toString().getBytes(StandardCharsets.UTF_8)); }
        } catch (IOException error) { Log.e("JuitarWeb", "handle=" + error); }
    }

    private void writeResponse(Socket socket, int status, String type, byte[] data) throws IOException {
        OutputStream out = socket.getOutputStream();
        String header = "HTTP/1.1 " + status + " OK\r\nContent-Type: " + type + "\r\nContent-Length: " + data.length + "\r\nConnection: close\r\n\r\n";
        out.write(header.getBytes(StandardCharsets.US_ASCII)); out.write(data); out.flush();
    }

    private String contentType(String path) {
        String lower = path == null ? "" : path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".mjs") || lower.endsWith(".js")) return "text/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".json") || lower.endsWith(".map")) return "application/json";
        if (lower.endsWith(".wasm")) return "application/wasm";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".ttf")) return "font/ttf";
        if (lower.endsWith(".otf")) return "font/otf";
        if (lower.endsWith(".eot")) return "application/vnd.ms-fontobject";
        if (lower.endsWith(".pdf")) return "application/pdf";
        if (lower.endsWith(".sf2")) return "application/octet-stream";
        if (lower.endsWith(".musicxml") || lower.endsWith(".xml")) return "application/xml";
        return "application/octet-stream";
    }

    @Override public void onDestroy() {
        try { if (server != null) server.close(); } catch (IOException ignored) { }
        super.onDestroy();
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == EXPORT_DOCUMENT_REQUEST) {
            byte[] payload = pendingExportBytes;
            pendingExportBytes = null;
            if (resultCode != RESULT_OK || data == null || data.getData() == null) {
                Log.i("JuitarWeb", "export cancelled");
                dispatchExportResult("cancelled", "User cancelled export");
                return;
            }
            if (payload == null) {
                dispatchExportResult("error", "No export payload");
                return;
            }
            try (OutputStream out = getContentResolver().openOutputStream(data.getData())) {
                if (out == null) throw new IOException("Cannot open destination URI");
                out.write(payload);
                out.flush();
                Log.i("JuitarWeb", "export saved bytes=" + payload.length + " uri=" + data.getData());
                dispatchExportResult("saved", data.getData().toString());
            } catch (Exception error) {
                Log.e("JuitarWeb", "export write=" + error);
                dispatchExportResult("error", error.getMessage());
            }
            return;
        }
        if (requestCode != FILE_CHOOSER_REQUEST || fileChooserCallback == null) return;
        Uri[] results = null;
        if (resultCode == RESULT_OK && data != null) {
            if (data.getClipData() != null && data.getClipData().getItemCount() > 0) {
                int count = data.getClipData().getItemCount(); results = new Uri[count];
                for (int i = 0; i < count; i++) results[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) results = new Uri[]{ data.getData() };
        }
        fileChooserCallback.onReceiveValue(results); fileChooserCallback = null;
    }

    @Override public void onBackPressed() {
        if (webView != null) {
            webView.evaluateJavascript("(window.handleAndroidBack && window.handleAndroidBack()) || false", value -> {
                if (!"true".equals(value)) {
                    if (webView.canGoBack()) webView.goBack(); else MainActivity.super.onBackPressed();
                }
            });
        } else super.onBackPressed();
    }
}
