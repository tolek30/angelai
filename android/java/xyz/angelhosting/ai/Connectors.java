package xyz.angelhosting.ai;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Connectors (remote MCP servers) and the skills library. Keys are encrypted and never given to the page. */
final class Connectors {
  private static final String LIBRARY = "https://angelhosting.xyz/ai-cloud/skills";
  private static final int MAX = 2 * 1024 * 1024;
  private final SharedPreferences store;
  private final File skills;

  Connectors(Context context) {
    store = context.getSharedPreferences("connectors", Context.MODE_PRIVATE);
    skills = new File(context.getFilesDir(), "skills");
  }

  /** Returns JSON for the page. */
  String call(String name, String args) {
    try {
      JSONObject a = new JSONObject(args);
      switch (name) {
        case "list": { synchronized (this) { return views().toString(); } }
        case "add": { synchronized (this) { return add(a).toString(); } }
        case "remove": { synchronized (this) { change(a.getString("id"), null); } return "true"; }
        case "toggle": { synchronized (this) { change(a.getString("id"), a.getBoolean("on")); } return "true"; }
        case "post": return post(a).toString();
        case "library": return library().toString();
        case "installed": return installed().toString();
        case "install": return install(a.getString("name"));
        case "uninstall": {
          File dir = new File(skills, skillName(a.getString("name")));
          new File(dir, "SKILL.md").delete();
          dir.delete();
          return "true";
        }
        case "read": return new JSONObject().put("text", text(new File(new File(skills, skillName(a.getString("name"))), "SKILL.md"))).toString();
        case "signin": return error("Signing in works in the Windows app only.");
        default: return error("Unknown action.");
      }
    } catch (java.io.IOException e) {
      return error("It could not be reached.");
    } catch (Exception e) {
      return error(e.getMessage());
    }
  }

  private static String error(String why) {
    try { return new JSONObject().put("error", why == null ? "That did not work." : why).toString(); }
    catch (Exception e) { return "{\"error\":\"That did not work.\"}"; }
  }

  private JSONArray load() throws Exception { return new JSONArray(store.getString("list", "[]")); }
  private void save(JSONArray list) { store.edit().putString("list", list.toString()).apply(); }

  private static JSONObject view(JSONObject c) throws Exception {
    return new JSONObject().put("id", c.getString("id")).put("name", c.getString("name")).put("url", c.getString("url"))
        .put("on", c.optBoolean("on", true)).put("auth", c.getString("auth")).put("signedIn", c.getString("auth").equals("none") || c.has("secret"));
  }

  private JSONArray views() throws Exception {
    JSONArray list = load(), out = new JSONArray();
    for (int i = 0; i < list.length(); i++) out.put(view(list.getJSONObject(i)));
    return out;
  }

  private JSONObject add(JSONObject a) throws Exception {
    URL url = new URL(a.getString("url"));
    if (!url.getProtocol().equals("https") || url.getUserInfo() != null) throw new Exception("A connector address has to start with https://");
    JSONArray list = load();
    for (int i = 0; i < list.length(); i++) if (list.getJSONObject(i).getString("url").equals(url.toString())) throw new Exception("That connector is already added.");
    if (list.length() >= 20) throw new Exception("Remove a connector first: there is room for 20.");
    String key = a.optString("token", "").trim();
    String auth = key.isEmpty() ? "none" : "token";
    if (key.isEmpty() && a.optString("auth").equals("oauth")) throw new Exception("Signing in works in the Windows app only.");
    byte[] random = new byte[6];
    new SecureRandom().nextBytes(random);
    String label = a.optString("name", "").isEmpty() ? url.getHost() : a.getString("name");
    JSONObject c = new JSONObject().put("id", "c" + Base64.encodeToString(random, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING))
        .put("name", label.substring(0, Math.min(40, label.length()))).put("url", url.toString()).put("on", true).put("auth", auth);
    if (!key.isEmpty()) c.put("secret", seal(key));
    list.put(c);
    save(list);
    return view(c);
  }

  private void change(String id, Boolean on) throws Exception {
    JSONArray list = load(), out = new JSONArray();
    for (int i = 0; i < list.length(); i++) {
      JSONObject c = list.getJSONObject(i);
      if (c.getString("id").equals(id)) {
        if (on == null) continue;
        c.put("on", on.booleanValue());
      }
      out.put(c);
    }
    save(out);
  }

  // one MCP message. Redirects are refused, so a key never travels to another address
  private JSONObject post(JSONObject a) throws Exception {
    JSONObject c = null;
    synchronized (this) {
      JSONArray list = load();
      for (int i = 0; i < list.length(); i++) if (list.getJSONObject(i).getString("id").equals(a.getString("id"))) c = list.getJSONObject(i);
    }
    if (c == null) throw new Exception("That connector is gone.");
    String body = a.getString("body");
    HttpURLConnection h = (HttpURLConnection) new URL(c.getString("url")).openConnection();
    try {
      h.setInstanceFollowRedirects(false);
      h.setConnectTimeout(15000);
      h.setReadTimeout(60000);
      h.setRequestMethod("POST");
      h.setDoOutput(true);
      h.setRequestProperty("Content-Type", "application/json");
      h.setRequestProperty("Accept", "application/json, text/event-stream");
      if (c.has("secret")) h.setRequestProperty("Authorization", "Bearer " + unseal(c.getString("secret")));
      if (!a.optString("session").isEmpty()) h.setRequestProperty("Mcp-Session-Id", a.getString("session"));
      if (!a.optString("version").isEmpty()) h.setRequestProperty("MCP-Protocol-Version", a.getString("version"));
      try (OutputStream out = h.getOutputStream()) { out.write(body.getBytes(StandardCharsets.UTF_8)); }
      int status = h.getResponseCode();
      if (status >= 300 && status < 400) throw new Exception("The connector tried to send the app elsewhere.");
      String type = h.getContentType() == null ? "" : h.getContentType();
      Object want = new JSONObject(body).opt("id");
      StringBuilder text = new StringBuilder();
      InputStream in = status < 400 ? h.getInputStream() : h.getErrorStream();
      if (in != null) try (BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
        char[] block = new char[8192];
        if (type.contains("event-stream")) {
          // a stream may stay open, so stop at the answer
          for (String row; (row = reader.readLine()) != null;) {
            text.append(row).append('\n');
            if (text.length() > MAX) throw new Exception("The connector sent too much at once.");
            if (want != null && row.startsWith("data:")) {
              try { if (String.valueOf(want).equals(String.valueOf(new JSONObject(row.substring(5)).opt("id")))) break; } catch (org.json.JSONException ignored) { }
            }
          }
        } else {
          for (int n; (n = reader.read(block)) > 0;) {
            text.append(block, 0, n);
            if (text.length() > MAX) throw new Exception("The connector sent too much at once.");
          }
        }
      }
      String session = h.getHeaderField("Mcp-Session-Id");
      return new JSONObject().put("status", status).put("type", type).put("session", session == null ? "" : session).put("text", text.toString());
    } finally {
      h.disconnect();
    }
  }

  // ---- the key that protects saved connector keys lives in the phone's key store ----
  private static SecretKey key() throws Exception {
    KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
    keys.load(null);
    if (!keys.containsAlias("connectors")) {
      KeyGenerator make = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
      make.init(new KeyGenParameterSpec.Builder("connectors", KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
      make.generateKey();
    }
    return (SecretKey) keys.getKey("connectors", null);
  }

  private static String seal(String value) throws Exception {
    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
    cipher.init(Cipher.ENCRYPT_MODE, key());
    return Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
  }

  private static String unseal(String sealed) throws Exception {
    String[] parts = sealed.split(":");
    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
    cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
    return new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
  }

  // ---- skills ----
  private static String skillName(String name) throws Exception {
    if (!name.matches("[a-z0-9][a-z0-9-]{0,40}")) throw new Exception("There is no skill with that name.");
    return name;
  }

  private static String text(File file) throws Exception {
    if (!file.isFile()) throw new Exception("There is no skill with that name.");
    return new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
  }

  private static String fetch(String where) throws Exception {
    HttpURLConnection h = (HttpURLConnection) new URL(LIBRARY + where).openConnection();
    try {
      h.setInstanceFollowRedirects(false);
      h.setConnectTimeout(10000);
      h.setReadTimeout(10000);
      if (h.getResponseCode() != 200) throw new Exception("The skills library could not be reached.");
      StringBuilder text = new StringBuilder();
      try (InputStreamReader reader = new InputStreamReader(h.getInputStream(), StandardCharsets.UTF_8)) {
        char[] block = new char[8192];
        for (int n; (n = reader.read(block)) > 0;) {
          text.append(block, 0, n);
          if (text.length() > 256 * 1024) throw new Exception("The skills library sent too much.");
        }
      }
      return text.toString();
    } finally {
      h.disconnect();
    }
  }

  private JSONArray library() throws Exception {
    JSONArray list = new JSONArray(fetch("")), out = new JSONArray();
    for (int i = 0; i < list.length(); i++) {
      String name = skillName(list.getJSONObject(i).getString("name"));
      out.put(new JSONObject().put("name", name).put("description", list.getJSONObject(i).optString("description"))
          .put("installed", new File(new File(skills, name), "SKILL.md").isFile()));
    }
    return out;
  }

  private String install(String name) throws Exception {
    String text = fetch("/" + skillName(name));
    File dir = new File(skills, name);
    dir.mkdirs();
    Files.write(new File(dir, "SKILL.md").toPath(), text.getBytes(StandardCharsets.UTF_8));
    return "true";
  }

  private JSONArray installed() throws Exception {
    JSONArray out = new JSONArray();
    File[] dirs = skills.listFiles();
    if (dirs == null) return out;
    Pattern about = Pattern.compile("(?mi)^description:\\s*(.+)$");
    for (File dir : dirs) {
      File file = new File(dir, "SKILL.md");
      if (!file.isFile()) continue;
      Matcher m = about.matcher(text(file));
      out.put(new JSONObject().put("name", dir.getName()).put("description", m.find() ? m.group(1).trim() : ""));
    }
    return out;
  }
}
