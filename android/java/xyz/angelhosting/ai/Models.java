// Models: downloaded from angelhosting.xyz, checked against the sizes and hashes built into the app,
// and run by the packaged llama.cpp server on this phone only. One model is in memory at a time.
package xyz.angelhosting.ai;

import android.app.ActivityManager;
import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Set;
import java.util.HashSet;
import java.util.Collections;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Iterator;
import java.util.List;
import java.util.function.Consumer;

class Models {
  private static final String BASE = "https://angelhosting.xyz/ai-models/";
  private final Context context;
  private final Consumer<Boolean> busy;
  private final JSONObject manifest;
  private final File dir;
  private Process server;
  private String running, key = "", error = "";
  private int port;
  private volatile String downloadModel, downloadState, downloadMessage = "";
  private volatile int pct;

  Models(Context context, Consumer<Boolean> busy) {
    this.context = context;
    this.busy = busy;
    dir = new File(context.getFilesDir(), "models");
    dir.mkdirs();
    try (InputStream in = context.getAssets().open("manifest.json")) {
      manifest = new JSONObject(new String(in.readAllBytes(), StandardCharsets.UTF_8));
    } catch (Exception e) { throw new IllegalStateException(e); }
  }

  private JSONArray files(String model) {
    JSONObject entry = manifest.optJSONObject(model);
    return entry == null ? new JSONArray() : entry.optJSONArray("files");
  }

  private boolean have(JSONObject f) { return new File(dir, f.optString("name")).length() == f.optLong("size"); }

  private boolean installed(String model) {
    JSONArray files = files(model);
    for (int i = 0; i < files.length(); i++) if (!have(files.optJSONObject(i))) return false;
    return files.length() > 0;
  }

  private Set<String> namesOf(String model) {
    Set<String> names = new HashSet<>();
    JSONArray files = files(model);
    for (int i = 0; i < files.length(); i++) names.add(files.optJSONObject(i).optString("name"));
    return names;
  }

  // files no other downloaded model needs
  private Set<String> removable(String model) {
    Set<String> names = namesOf(model);
    for (Iterator<String> it = manifest.keys(); it.hasNext(); ) {
      String other = it.next();
      if (!other.equals(model) && installed(other)) names.removeAll(namesOf(other));
    }
    return names;
  }

  synchronized String remove(String model) {
    if (!manifest.has(model)) return "{\"error\":\"Unknown model.\"}";
    if ("running".equals(downloadState)) return "{\"error\":\"Wait for the download to finish first.\"}";
    Set<String> names = removable(model);
    if (running != null) for (String name : namesOf(running)) if (names.contains(name)) { stop(); break; }
    boolean ok = true;
    for (String name : names) for (File f : new File[] { new File(dir, name), new File(dir, name + ".part") }) if (f.exists()) ok &= f.delete();
    if (model.equals(downloadModel)) { downloadModel = null; downloadState = null; }
    return ok ? "{}" : "{\"error\":\"Could not delete the files.\"}";
  }

  synchronized String status() {
    try {
      if (server != null && !server.isAlive()) {
        server = null; running = null;
        error = "The model engine stopped. The phone may not have enough free memory.";
      }
      JSONArray installed = new JSONArray(), all = new JSONArray();
      JSONObject sizes = new JSONObject(), left = new JSONObject(), frees = new JSONObject(), shares = new JSONObject();
      for (Iterator<String> it = manifest.keys(); it.hasNext(); ) {
        String model = it.next();
        if (manifest.getJSONObject(model).optBoolean("desktop")) continue;
        all.put(model);
        if (installed(model)) installed.put(model);
        long total = 0, missing = 0;
        for (int i = 0; i < files(model).length(); i++) {
          JSONObject f = files(model).getJSONObject(i);
          total += f.getLong("size");
          if (!have(f)) missing += Math.max(0, f.getLong("size") - new File(dir, f.getString("name") + ".part").length());
        }
        sizes.put(model, total);
        left.put(model, missing);
        long freed = 0;
        for (String name : removable(model)) freed += new File(dir, name).length() + new File(dir, name + ".part").length();
        frees.put(model, freed);
        JSONArray sharing = new JSONArray();
        for (Iterator<String> o = manifest.keys(); o.hasNext(); ) {
          String other = o.next();
          if (!other.equals(model) && installed(other) && !Collections.disjoint(namesOf(other), namesOf(model))) sharing.put(other);
        }
        shares.put(model, sharing);
      }
      JSONObject out = new JSONObject().put("models", all).put("installed", installed).put("sizes", sizes).put("left", left).put("frees", frees).put("shares", shares)
          .put("running", running == null ? JSONObject.NULL : running).put("port", port).put("key", key).put("error", error);
      out.put("download", downloadModel == null ? JSONObject.NULL
          : new JSONObject().put("model", downloadModel).put("pct", pct).put("state", downloadState).put("message", downloadMessage));
      return out.toString();
    } catch (Exception e) { return "{\"installed\":[],\"sizes\":{},\"running\":null,\"download\":null}"; }
  }

  synchronized boolean download(String model) {
    if (!manifest.has(model) || "running".equals(downloadState)) return false;
    downloadModel = model; downloadState = "running"; downloadMessage = ""; pct = 0;
    new Thread(() -> {
      busy.accept(true);
      try {
        JSONArray files = files(model);
        long total = 0, got = 0;
        for (int i = 0; i < files.length(); i++) {
          total += files.getJSONObject(i).getLong("size");
          if (have(files.getJSONObject(i))) got += files.getJSONObject(i).getLong("size");
        }
        if (dir.getUsableSpace() < total - got + 200_000_000L) throw new IOException("Not enough free storage.");
        for (int i = 0; i < files.length(); i++) {
          JSONObject f = files.getJSONObject(i);
          if (!have(f)) got = fetch(f, got, total);
        }
        pct = 100; downloadState = "done";
      } catch (Exception e) {
        downloadMessage = String.valueOf(e.getMessage()); downloadState = "failed";
      }
      busy.accept(false);
    }).start();
    return true;
  }

  // one connection: appends to the partial file until the server stops sending
  private void receive(String name, File part, long others, long total) throws IOException {
    long at = part.length();
    HttpURLConnection c = (HttpURLConnection) new URL(BASE + name).openConnection();
    try {
      c.setConnectTimeout(20000); c.setReadTimeout(30000);
      if (at > 0) c.setRequestProperty("Range", "bytes=" + at + "-");
      int code = c.getResponseCode();
      if (code != 200 && code != 206) throw new IOException("Server answered " + code);
      if (code != 206) at = 0;
      byte[] buffer = new byte[1 << 16];
      try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(part, at > 0)) {
        for (int n; (n = in.read(buffer)) > 0; ) {
          out.write(buffer, 0, n);
          at += n;
          pct = (int) Math.min(99, 100 * (others + at) / total);
        }
      }
    } finally { c.disconnect(); }
  }

  // A dropped or stalled connection continues where it stopped; it gives up only after several tries without progress.
  private long fetch(JSONObject f, long got, long total) throws Exception {
    String name = f.getString("name");
    long size = f.getLong("size");
    File part = new File(dir, name + ".part");
    if (part.length() > size) part.delete();
    for (int failed = 0; part.length() < size; ) {
      long before = part.length();
      try { receive(name, part, got, total); }
      catch (IOException e) {
        if (dir.getUsableSpace() < 50_000_000L) throw new IOException("Not enough free storage.");
      }
      if (part.length() >= size) break;
      failed = part.length() > before ? 1 : failed + 1;
      if (failed >= 6) throw new IOException("The connection keeps dropping. Press Download to continue where it stopped.");
      Thread.sleep(2000L * failed);
    }
    got += size;
    MessageDigest hash = MessageDigest.getInstance("SHA-256");
    byte[] buffer = new byte[1 << 16];
    try (InputStream in = new FileInputStream(part)) {
      for (int n; (n = in.read(buffer)) > 0; ) hash.update(buffer, 0, n);
    }
    if (!hex(hash.digest()).equals(f.getString("sha256"))) { part.delete(); throw new IOException("The download was damaged. Try again."); }
    if (!part.renameTo(new File(dir, name))) throw new IOException("Could not save the model.");
    return got;
  }

  private static String hex(byte[] bytes) {
    StringBuilder out = new StringBuilder();
    for (byte b : bytes) out.append(String.format("%02x", b));
    return out.toString();
  }

  synchronized void stop() {
    if (server != null) server.destroy();
    server = null; running = null;
  }

  synchronized boolean start(String model) {
    if (!installed(model)) return false;
    if (model.equals(running) && server != null && server.isAlive()) return true;
    stop();
    try {
      try (ServerSocket socket = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) { port = socket.getLocalPort(); }
      byte[] random = new byte[24];
      new SecureRandom().nextBytes(random);
      key = hex(random); error = "";
      ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
      ((ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE)).getMemoryInfo(memory);
      String libs = context.getApplicationInfo().nativeLibraryDir;
      JSONArray files = files(model);
      List<String> args = new ArrayList<>(Arrays.asList(libs + "/libllamaserver.so",
          "-m", new File(dir, files.getJSONObject(0).getString("name")).getPath(),
          "--host", "127.0.0.1", "--port", String.valueOf(port),
          "-c", memory.totalMem > 7_000_000_000L ? "8192" : "4096", "--jinja", "--no-webui"));
      if (files.length() > 1) args.addAll(Arrays.asList("--mmproj", new File(dir, files.getJSONObject(1).getString("name")).getPath(), "--image-max-tokens", "512"));
      ProcessBuilder builder = new ProcessBuilder(args).directory(context.getFilesDir())
          .redirectErrorStream(true).redirectOutput(new File(context.getCacheDir(), "engine.log"));
      builder.environment().put("LD_LIBRARY_PATH", libs);
      builder.environment().put("LLAMA_API_KEY", key);
      builder.environment().put("HOME", context.getFilesDir().getPath());
      builder.environment().put("TMPDIR", context.getCacheDir().getPath());
      server = builder.start();
      running = model;
      return true;
    } catch (Exception e) {
      error = "Could not start the model engine.";
      return false;
    }
  }
}
