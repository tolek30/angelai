// AngelHosting account access. The user signs in on the real site in a separate view with no bridge,
// so the app never sees the password. Only the calls listed here can be made with that session.
package xyz.angelhosting.ai;

import android.app.Activity;
import android.app.Dialog;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONObject;
import org.json.JSONTokener;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.function.Consumer;

class Account {
  private static final String ORIGIN = "https://manage.angelhosting.xyz";
  private final Activity activity;
  private final ExecutorService background;
  private final String agent;

  Account(Activity activity, ExecutorService background) {
    this.activity = activity;
    this.background = background;
    agent = WebSettings.getDefaultUserAgent(activity);
  }

  private static String id(JSONObject args, String name) {
    String v = args.optString(name);
    if (!v.matches("[\\w-]{1,64}")) throw new IllegalArgumentException("Invalid id");
    return v;
  }

  // a path inside a server: no parent folders, no odd characters
  private static String file(JSONObject args, String name) {
    String p = args.optString(name, "/");
    if (p.length() > 300 || p.matches("(?s).*(^|/)\\.\\.(/|$).*") || p.indexOf('\n') >= 0 || p.indexOf('\r') >= 0 || p.indexOf(0) >= 0)
      throw new IllegalArgumentException("Invalid path");
    return p;
  }

  private static String runtime(JSONObject args, String rest) { return "/api/servers/" + id(args, "server") + "/runtime/" + rest; }

  JSONObject call(String name, String json) {
    try {
      try {
        JSONObject a = new JSONObject(json), body = null;
        String method = "GET", path;
        switch (name) {
          case "account": path = "/api/servers/create-data"; break;
          case "servers": path = "/api/servers"; break;
          case "resources": path = "/api/servers/" + id(a, "server") + "/runtime/resources"; break;
          case "files": path = runtime(a, "files?directory=" + java.net.URLEncoder.encode(file(a, "folder"), "UTF-8")); break;
          case "file": path = runtime(a, "files/contents?file=" + java.net.URLEncoder.encode(file(a, "path"), "UTF-8")); break;
          case "write": method = "POST"; path = runtime(a, "files/write"); body = new JSONObject().put("file", file(a, "path")).put("content", a.getString("content")); break;
          case "command": { String c = a.getString("command"); method = "POST"; path = runtime(a, "command"); body = new JSONObject().put("command", c.substring(0, Math.min(c.length(), 2000))); break; }
          case "activity": path = runtime(a, "activity"); break;
          case "startup": path = runtime(a, "startup"); break;
          case "backups": path = runtime(a, "backups"); break;
          case "backup": method = "POST"; path = runtime(a, "backups"); body = new JSONObject(); break;
          case "tickets": path = "/api/tickets"; break;
          case "products": path = "/api/products/by-location/" + id(a, "egg") + "/" + id(a, "location"); break;
          case "power": {
            String signal = a.optString("signal");
            if (!signal.matches("start|stop|restart")) throw new IllegalArgumentException("Invalid signal");
            method = "POST"; path = "/api/servers/" + id(a, "server") + "/runtime/power";
            body = new JSONObject().put("signal", signal);
            break;
          }
          case "create": {
            String title = a.optString("name");
            method = "POST"; path = "/api/servers/create";
            body = new JSONObject().put("name", title.substring(0, Math.min(title.length(), 191)))
                .put("egg", id(a, "egg")).put("location", id(a, "location")).put("product", id(a, "product"));
            break;
          }
          default: throw new IllegalArgumentException("Unknown action");
        }
        return request(method, path, body);
      } catch (Exception e) {
        return new JSONObject().put("status", 0).put("error", String.valueOf(e.getMessage()));
      }
    } catch (Exception e) { return new JSONObject(); }
  }

  private JSONObject request(String method, String path, JSONObject body) throws Exception {
    CookieManager cookies = CookieManager.getInstance();
    String jar = cookies.getCookie(ORIGIN);
    if (jar == null) return new JSONObject().put("status", 401);
    HttpURLConnection c = (HttpURLConnection) new URL(ORIGIN + path).openConnection();
    c.setConnectTimeout(20000); c.setReadTimeout(30000);
    c.setInstanceFollowRedirects(false);
    c.setRequestMethod(method);
    c.setRequestProperty("Cookie", jar);
    c.setRequestProperty("User-Agent", agent);
    c.setRequestProperty("Accept", "application/json");
    c.setRequestProperty("Content-Type", "application/json");
    c.setRequestProperty("X-Requested-With", "XMLHttpRequest");
    c.setRequestProperty("Origin", ORIGIN);
    c.setRequestProperty("Referer", ORIGIN + "/");
    for (String cookie : jar.split(";\\s*"))
      if (cookie.startsWith("XSRF-TOKEN=")) c.setRequestProperty("X-XSRF-TOKEN", URLDecoder.decode(cookie.substring(11), "UTF-8"));
    if (body != null) {
      c.setDoOutput(true);
      try (OutputStream out = c.getOutputStream()) { out.write(body.toString().getBytes(StandardCharsets.UTF_8)); }
    }
    int status = c.getResponseCode();
    for (Map.Entry<String, List<String>> header : c.getHeaderFields().entrySet())
      if ("set-cookie".equalsIgnoreCase(header.getKey())) for (String value : header.getValue()) cookies.setCookie(ORIGIN, value);
    Object data = JSONObject.NULL;
    try (InputStream in = status < 400 ? c.getInputStream() : c.getErrorStream()) {
      Object parsed = new JSONTokener(new String(in.readAllBytes(), StandardCharsets.UTF_8)).nextValue();
      if (!(parsed instanceof String)) data = parsed;
    } catch (Exception ignored) { }
    return new JSONObject().put("status", status).put("data", data);
  }

  // shows the real login page; reports true once the session works
  void connect(Consumer<Boolean> done) {
    Dialog dialog = new Dialog(activity, android.R.style.Theme_Material_NoActionBar);
    LinearLayout column = new LinearLayout(activity);
    column.setOrientation(LinearLayout.VERTICAL);
    TextView address = new TextView(activity);
    address.setPadding(40, 30, 40, 30);
    address.setTextColor(0xffffffff);
    WebView view = new WebView(activity);
    view.getSettings().setJavaScriptEnabled(true);
    view.getSettings().setDomStorageEnabled(true);
    view.setWebViewClient(new WebViewClient() {
      // always show which site the user is typing into
      @Override public void doUpdateVisitedHistory(WebView v, String url, boolean reload) {
        address.setText("Sign in: " + android.net.Uri.parse(url).getHost() + "   (Back to cancel)");
      }
    });
    column.addView(address);
    column.addView(view, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
    dialog.setContentView(column);
    Handler main = new Handler(Looper.getMainLooper());
    boolean[] ok = { false }, closed = { false };
    Runnable[] check = new Runnable[1];
    check[0] = () -> {
      if (closed[0]) return;
      String url = view.getUrl();
      if (url == null || !url.startsWith(ORIGIN + "/") || url.matches(".*/(login|register|password).*")) { main.postDelayed(check[0], 1500); return; }
      background.execute(() -> {
        boolean works = call("account", "{}").optInt("status") == 200;
        main.post(() -> {
          if (closed[0]) return;
          if (works) { ok[0] = true; dialog.dismiss(); }
          else main.postDelayed(check[0], 1500);
        });
      });
    };
    dialog.setOnDismissListener(d -> {
      closed[0] = true;
      CookieManager.getInstance().flush();
      view.destroy();
      done.accept(ok[0]);
    });
    dialog.show();
    view.loadUrl(ORIGIN + "/login");
    main.postDelayed(check[0], 1500);
  }

  void disconnect() {
    CookieManager.getInstance().removeAllCookies(null);
    CookieManager.getInstance().flush();
    WebStorage.getInstance().deleteOrigin(ORIGIN);
  }
}
