// In-app updates: the pages and the shared logic can be replaced without installing a new APK.
// A bundle is one file signed with AngelHosting's private key. Nothing is used unless the signature matches.
package xyz.angelhosting.ai;

import android.content.Context;
import android.net.Uri;
import android.util.Base64;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;

final class Updates {
  private static final String PUBLIC = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEqwVmkgv9GUt1soioVhjKxugJO3Ai44P+pDhEsoDiac6g2hL0V33EaDgnzHjk/bBLJTZqxA+UygR1VWfjEFb2uw==";
  private static final String FROM = "https://angelhosting\\.xyz/ai-models/[A-Za-z0-9._-]+";
  private static final int LIMIT = 8 * 1024 * 1024;
  // only these names are ever written, whatever a bundle says
  private static final String[] NAMES = { "index.html", "android.js", "ui.js", "agent.js", "brain.js", "modes.js", "work.js", "knowledge.js" };

  private final Context context;
  private final File folder;
  private String running;

  Updates(Context context) {
    this.context = context;
    folder = new File(context.getFilesDir(), "updates");
    running = installed();
  }

  private String installed() {
    try { return context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionName; }
    catch (Exception e) { return "0.0.0"; }
  }

  private static boolean newer(String a, String b) {
    String[] x = a.split("\\."), y = b.split("\\.");
    for (int i = 0; i < 3; i++) {
      int d = number(x, i) - number(y, i);
      if (d != 0) return d > 0;
    }
    return false;
  }

  private static int number(String[] parts, int i) {
    try { return i < parts.length ? Integer.parseInt(parts[i]) : 0; } catch (NumberFormatException e) { return 0; }
  }

  private JSONObject open(byte[] bytes, String signature) throws Exception {
    Signature check = Signature.getInstance("SHA256withECDSA");
    check.initVerify(KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(Base64.decode(PUBLIC, Base64.DEFAULT))));
    check.update(bytes);
    if (!check.verify(Base64.decode(signature, Base64.DEFAULT))) throw new Exception("The update is not signed by AngelHosting.");
    JSONObject bundle = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
    if (!"android".equals(bundle.optString("platform")) || !bundle.optString("version").matches("\\d+\\.\\d+\\.\\d+")) throw new Exception("The update is not complete.");
    JSONObject files = bundle.getJSONObject("files");
    for (String name : NAMES) if (!files.has(name)) throw new Exception("The update is not complete.");
    if (newer(bundle.optString("minShell", "999.0.0"), installed())) throw new Exception("This update needs the new APK.");
    return bundle;
  }

  /** The address of a verified newer page, or null to use the one inside the APK. */
  String page() {
    try {
      byte[] bytes = read(new FileInputStream(new File(folder, "bundle.json")));
      String signature = new String(read(new FileInputStream(new File(folder, "bundle.sig"))), StandardCharsets.UTF_8);
      JSONObject bundle = open(bytes, signature);
      if (!newer(bundle.getString("version"), installed())) return null;
      // written out again from the signed file on every start
      File live = new File(folder, "live");
      if (!live.isDirectory() && !live.mkdirs()) return null;
      for (String name : NAMES) write(new File(live, name), bundle.getJSONObject("files").getString(name).getBytes(StandardCharsets.UTF_8));
      running = bundle.getString("version");
      return Uri.fromFile(new File(live, "index.html")).toString();
    } catch (Exception e) { return null; }
  }

  JSONObject install(String url, String signature) {
    try {
      try {
        if (url == null || !url.matches(FROM)) throw new Exception("That is not an AngelHosting download.");
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000); c.setReadTimeout(30000); c.setUseCaches(false);
        if (c.getResponseCode() != 200) throw new Exception("The update could not be downloaded.");
        byte[] bytes = read(c.getInputStream());
        JSONObject bundle = open(bytes, signature);
        if (!newer(bundle.getString("version"), running)) throw new Exception("This version is already installed.");
        if (!folder.isDirectory() && !folder.mkdirs()) throw new Exception("There is no room for the update.");
        write(new File(folder, "bundle.json"), bytes);
        write(new File(folder, "bundle.sig"), signature.getBytes(StandardCharsets.UTF_8));
        return new JSONObject().put("version", bundle.getString("version"));
      } catch (Exception e) {
        return new JSONObject().put("error", String.valueOf(e.getMessage()));
      }
    } catch (org.json.JSONException e) { return new JSONObject(); }
  }

  void discard() {
    new File(folder, "bundle.json").delete();
    new File(folder, "bundle.sig").delete();
    running = installed();
  }

  private static byte[] read(InputStream stream) throws IOException {
    try (InputStream in = stream) {
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      byte[] buffer = new byte[65536];
      for (int n; (n = in.read(buffer)) > 0; ) {
        out.write(buffer, 0, n);
        if (out.size() > LIMIT) throw new IOException("The update is too large.");
      }
      return out.toByteArray();
    }
  }

  private static void write(File file, byte[] bytes) throws IOException {
    try (FileOutputStream out = new FileOutputStream(file)) { out.write(bytes); }
  }
}
