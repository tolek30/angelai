// The app window: the same web interface as on Windows, plus the bridge to the models and the account.
package xyz.angelhosting.ai;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import org.json.JSONObject;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {
  private static final int PICK = 1;
  private WebView web;
  private Models models;
  private Account account;
  private Updates updates;
  private Connectors connectors;
  private final android.os.Handler handler = new android.os.Handler(android.os.Looper.getMainLooper());
  private Runnable waiting;
  private ValueCallback<Uri[]> picking;
  private final ExecutorService background = Executors.newFixedThreadPool(3);

  @Override
  protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    models = new Models(this, busy -> runOnUiThread(() -> {
      // the screen stays on while a model downloads
      if (busy) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
      else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }));
    account = new Account(this, background);
    connectors = new Connectors(this);
    web = new WebView(this);
    web.setBackgroundColor(0xff080808);
    WebSettings settings = web.getSettings();
    settings.setJavaScriptEnabled(true);
    settings.setDomStorageEnabled(true);
    settings.setAllowContentAccess(false);
    web.addJavascriptInterface(new Bridge(), "Native");
    // this page is the only one that ever loads here, so the bridge is never exposed to a website
    web.setWebViewClient(new WebViewClient() {
      @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri url = request.getUrl();
        if ("https".equals(url.getScheme())) startActivity(new Intent(Intent.ACTION_VIEW, url));
        return true;
      }
    });
    web.setWebChromeClient(new WebChromeClient() {
      @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
        if (picking != null) picking.onReceiveValue(null);
        picking = callback;
        Intent pick = new Intent(Intent.ACTION_GET_CONTENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE);
        try { startActivityForResult(pick, PICK); }
        catch (Exception e) { picking = null; return false; }
        return true;
      }
    });
    setContentView(web);
    updates = new Updates(this);
    show();
  }

  // the installed pages, or a newer signed update; a broken update falls back by itself
  private void show() {
    String update = updates.page();
    if (waiting != null) handler.removeCallbacks(waiting);
    web.getSettings().setAllowFileAccess(update != null);
    if (update != null) {
      waiting = () -> { updates.discard(); show(); };
      handler.postDelayed(waiting, 20000);
    }
    web.loadUrl(update != null ? update : "file:///android_asset/index.html");
  }

  @Override
  protected void onActivityResult(int request, int result, Intent data) {
    if (request != PICK || picking == null) return;
    picking.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
    picking = null;
  }

  @Override
  public void onBackPressed() {
    web.evaluateJavascript("window.__back && window.__back()", handled -> { if (!"true".equals(handled)) moveTaskToBack(true); });
  }

  @Override
  protected void onDestroy() {
    models.stop();
    web.destroy();
    super.onDestroy();
  }

  private void reply(int id, String json) {
    runOnUiThread(() -> web.evaluateJavascript("window.__native(" + id + "," + json + ")", null));
  }

  private static String page(String query) {
    try {
      HttpURLConnection c = (HttpURLConnection) new URL("https://html.duckduckgo.com/html/?q="
          + URLEncoder.encode(query.substring(0, Math.min(query.length(), 200)), "UTF-8")).openConnection();
      c.setConnectTimeout(9000); c.setReadTimeout(9000);
      c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36");
      if (c.getResponseCode() != 200) return "";
      try (InputStream in = c.getInputStream()) {
        String html = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        return html.substring(0, Math.min(html.length(), 400000));
      }
    } catch (Exception e) { return ""; }
  }

  private class Bridge {
    @JavascriptInterface public void ready() { runOnUiThread(() -> { if (waiting != null) handler.removeCallbacks(waiting); }); }
    @JavascriptInterface public void update(int id, String url, String signature) {
      background.execute(() -> {
        JSONObject done = updates.install(url, signature);
        reply(id, done.toString());
        if (!done.has("error")) handler.postDelayed(MainActivity.this::show, 800);
      });
    }
    @JavascriptInterface public String status() { return models.status(); }
    @JavascriptInterface public boolean download(String model) { return models.download(model); }
    @JavascriptInterface public boolean start(String model) { return models.start(model); }
    @JavascriptInterface public void stop() { models.stop(); }
    @JavascriptInterface public String remove(String model) { return models.remove(model); }
    // the question's words go to DuckDuckGo and nowhere else; the page is only read as text
    @JavascriptInterface public void search(int id, String query) {
      background.execute(() -> reply(id, JSONObject.quote(page(query))));
    }
    @JavascriptInterface public void connect(int id) { runOnUiThread(() -> account.connect(ok -> reply(id, String.valueOf(ok)))); }
    @JavascriptInterface public void disconnect(int id) { runOnUiThread(() -> { account.disconnect(); reply(id, "true"); }); }
    @JavascriptInterface public void api(int id, String name, String args) {
      background.execute(() -> reply(id, account.call(name, args).toString()));
    }
    @JavascriptInterface public void connectors(int id, String name, String args) {
      background.execute(() -> reply(id, connectors.call(name, args)));
    }
    @JavascriptInterface public void copy(String text) {
      ((ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE)).setPrimaryClip(ClipData.newPlainText("AngelHosting AI", text));
    }
  }
}
