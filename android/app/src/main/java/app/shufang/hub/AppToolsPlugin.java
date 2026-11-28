package app.shufang.hub;

import android.Manifest;
import android.app.DownloadManager;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.View;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.core.content.FileProvider;
import androidx.lifecycle.Lifecycle;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.JSArray;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebChromeClient;

// 网页那边够不着的几件事：装新版本、把文件存到手机里、把文件发给别的 App、用浏览器打开链接
@CapacitorPlugin(
    name = "AppTools",
    permissions = {
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications")
    }
)
public class AppToolsPlugin extends Plugin {

    /* ---------------- 后台下载（前台服务保活） ---------------- */

    // 通知权限（安卓 13+ 才需要申请）。被拒也不影响下载，只是通知栏看不到进度。
    @PluginMethod
    public void bgPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || getPermissionState("notifications") == PermissionState.GRANTED) {
            call.resolve(new JSObject().put("granted", true));
            return;
        }
        requestPermissionForAlias("notifications", call, "bgPermissionCb");
    }

    @PermissionCallback
    private void bgPermissionCb(PluginCall call) {
        call.resolve(new JSObject().put("granted", getPermissionState("notifications") == PermissionState.GRANTED));
    }

    @PluginMethod
    public void bgStart(PluginCall call) {
        DownloadService.start(getContext(), call.getString("title", "书房"));
        call.resolve();
    }

    @PluginMethod
    public void bgUpdate(PluginCall call) {
        DownloadService.update(getContext(), call.getString("text", ""), call.getInt("done", 0), call.getInt("total", 0));
        call.resolve();
    }

    @PluginMethod
    public void bgStop(PluginCall call) {
        // 用户正看着 App 就不再弹「已完成」通知，只有在后台时才提醒
        boolean fg = false;
        try { fg = getActivity().getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED); } catch (Exception ignore) {}
        DownloadService.stop(getContext(), fg ? "" : call.getString("text", ""));
        // 下载结束时 App 若还在后台，把主网页的「可见」状态还给系统，别继续空转耗电
        new Handler(Looper.getMainLooper()).post(() -> {
            try {
                View wv = getBridge().getWebView();
                int real = getActivity().getWindow().getDecorView().getWindowVisibility();
                if (real != View.VISIBLE) wv.dispatchWindowVisibilityChanged(real);
            } catch (Exception ignore) {}
        });
        call.resolve();
    }

    // 系统有没有把书房列进「不限制后台 / 允许后台高耗电」
    @PluginMethod
    public void bgBattery(PluginCall call) {
        boolean ok = true;
        try {
            PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
            ok = pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
        } catch (Exception ignore) {}
        call.resolve(new JSObject().put("ignoring", ok).put("brand", Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.toLowerCase()));
    }

    // 弹系统对话框「允许书房在后台运行」；不行就打开书房的应用详情页让用户自己设
    @PluginMethod
    public void bgBatteryAsk(PluginCall call) {
        String pkg = getContext().getPackageName();
        if (!call.getBoolean("details", false)) {
            try {
                Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + pkg));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                call.resolve(new JSObject().put("opened", "dialog"));
                return;
            } catch (Exception ignore) {}
        }
        try {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + pkg));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve(new JSObject().put("opened", "details"));
        } catch (Exception e) {
            call.reject("打不开系统设置：" + e.getMessage());
        }
    }

    // App 切到后台时：如果正在下载，告诉主网页「你还是可见的」，
    // 免得网页内核把后台页面的计时器压慢、脚本变卡。下载结束后在 bgStop 里还原。
    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        if (!DownloadService.running) return;
        final Handler h = new Handler(Looper.getMainLooper());
        Runnable keep = () -> {
            try { if (DownloadService.running) getBridge().getWebView().dispatchWindowVisibilityChanged(View.VISIBLE); }
            catch (Exception ignore) {}
        };
        // 系统的「不可见」通知是在 onStop 之后异步发的，多补几次确保盖过它
        h.postDelayed(keep, 300);
        h.postDelayed(keep, 1200);
        h.postDelayed(keep, 3000);
    }
    // 交给系统下载器：切到别的 App 也接着下，通知栏有进度；同一版本已在下或已下完就直接接上
    @PluginMethod
    public void install(PluginCall call) {
        DownloadManager dm = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
        SharedPreferences prefs = getContext().getSharedPreferences("update", Context.MODE_PRIVATE);
        File apk = new File(getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "update.apk");
        String ver = call.getString("ver", "");
        long id = prefs.getLong("id", -1);
        long[] q = id >= 0 && ver.equals(prefs.getString("ver", "")) ? query(dm, id) : null;
        if (q == null || q[0] == DownloadManager.STATUS_FAILED || (q[0] == DownloadManager.STATUS_SUCCESSFUL && !apk.exists())) {
            if (id >= 0) dm.remove(id);
            apk.delete();
            id = dm.enqueue(new DownloadManager.Request(Uri.parse(call.getString("url")))
                .setTitle("书房 新版本")
                .setMimeType("application/vnd.android.package-archive")
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalFilesDir(getContext(), Environment.DIRECTORY_DOWNLOADS, "update.apk"));
            prefs.edit().putLong("id", id).putString("ver", ver).apply();
        }
        final long task = id;
        Handler h = new Handler(Looper.getMainLooper());
        h.post(new Runnable() {
            @Override
            public void run() {
                long[] s = query(dm, task);
                if (s == null || s[0] == DownloadManager.STATUS_FAILED) {
                    call.reject("下载失败");
                    return;
                }
                notifyListeners("progress", new JSObject().put("done", s[1]).put("total", s[2]));
                // 下完了但人在别的 App 里，等回到我们这边再弹安装
                if (s[0] != DownloadManager.STATUS_SUCCESSFUL || !getActivity().getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)) {
                    h.postDelayed(this, 500);
                    return;
                }
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
                getContext().startActivity(new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK));
                call.resolve();
            }
        });
    }

    private static long[] query(DownloadManager dm, long id) {
        try (Cursor c = dm.query(new DownloadManager.Query().setFilterById(id))) {
            if (c == null || !c.moveToFirst()) return null;
            return new long[] {
                c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)),
                c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)),
                c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)),
            };
        }
    }

    // 文件内容：文字用 text，图片这类用 base64
    private static byte[] bytes(PluginCall call) {
        String b64 = call.getString("base64");
        if (b64 != null) return Base64.decode(b64, Base64.DEFAULT);
        return call.getString("text", "").getBytes(StandardCharsets.UTF_8);
    }

    // 存到手机的「下载/书房」文件夹；老系统存不进去，就存到 App 自己的文件夹
    @PluginMethod
    public void save(PluginCall call) {
        try {
            String where = saveToDownloads(getContext(), call.getString("name", "未命名"), call.getString("mime", "application/octet-stream"), new ByteArrayInputStream(bytes(call)));
            call.resolve(new JSObject().put("where", where));
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    // 返回存到了哪里（给人看的说法）
    static String saveToDownloads(Context ctx, String name, String mime, InputStream in) throws Exception {
        OutputStream out;
        String where;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/书房");
            Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (uri == null) throw new Exception("系统没让存");
            out = ctx.getContentResolver().openOutputStream(uri);
            where = "下载/书房/" + name;
        } else {
            File file = new File(ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), name);
            out = new FileOutputStream(file);
            where = file.getAbsolutePath();
        }
        if (out == null) throw new Exception("系统没让存");
        try (OutputStream o = out) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
        }
        return where;
    }

    // 打开登录用的浏览器
    @PluginMethod
    public void login(PluginCall call) {
        getActivity().startActivity(new Intent(getContext(), LoginActivity.class)
            .putExtra("url", call.getString("url", ""))
            .putExtra("ua", call.getString("ua", ""))
            .putExtra("hint", call.getString("hint", "")));
        call.resolve();
    }

    // 某个网站现在存着哪些 Cookie（只给名字，不给内容），页面靠它判断登没登录
    // 别的应用分享过来的 txt：MainActivity 抄好文件后放进这里，页面用 takeShared 取走
    private static final java.util.List<JSObject> shared = new java.util.ArrayList<>();

    static void addShared(JSObject o) { synchronized (shared) { shared.add(o); } }

    @PluginMethod
    public void takeShared(PluginCall call) {
        JSArray arr = new JSArray();
        synchronized (shared) { for (JSObject o : shared) arr.put(o); shared.clear(); }
        call.resolve(new JSObject().put("items", arr));
    }

    // 读出抄好的那份文件（只认 App 自己临时目录里的），读完就删
    @PluginMethod
    public void readShared(PluginCall call) {
        final String path = call.getString("path", "");
        new Thread(() -> {
            try {
                File dir = new File(getContext().getCacheDir(), "shared").getCanonicalFile();
                File f = new File(path).getCanonicalFile();
                if (!f.getPath().startsWith(dir.getPath() + File.separator)) { call.reject("不是分享进来的文件"); return; }
                if (f.length() > 30L * 1024 * 1024) { f.delete(); call.reject("文件太大了（超过 30MB）"); return; }
                // 按文件大小一次读准，不多占内存
                byte[] data = new byte[(int) f.length()];
                try (InputStream in = new FileInputStream(f)) {
                    int off = 0, n;
                    while (off < data.length && (n = in.read(data, off, data.length - off)) > 0) off += n;
                }
                String b64 = Base64.encodeToString(data, Base64.NO_WRAP);
                data = null;
                call.resolve(new JSObject().put("data", b64));
                f.delete();
            } catch (OutOfMemoryError oom) {
                call.reject("文件太大，手机内存不够，没收下");
            } catch (Throwable t) {
                call.reject(String.valueOf(t.getMessage()));
            }
        }).start();
    }

    // 搜书：用看得见的真浏览器打开结果页，你点「下载这本书」后把那一页带回来
    private static PluginCall pendingBrowse;

    @PluginMethod
    public void browse(PluginCall call) {
        if (pendingBrowse != null) { try { pendingBrowse.resolve(new JSObject().put("cancelled", true)); } catch (Exception ignore) {} }
        call.setKeepAlive(true);
        pendingBrowse = call;
        getActivity().startActivity(new Intent(getContext(), LoginActivity.class)
            .putExtra("url", call.getString("url", ""))
            .putExtra("ua", call.getString("ua", ""))
            .putExtra("hint", call.getString("hint", ""))
            .putExtra("grab", call.getString("label", "下载这本书")));
    }

    static synchronized void finishBrowse(String data, String url) {
        PluginCall c = pendingBrowse;
        if (c == null) return;
        pendingBrowse = null;
        JSObject r = new JSObject();
        if (data == null) r.put("cancelled", true);
        else r.put("data", data).put("url", url);
        try { c.resolve(r); c.setKeepAlive(false); } catch (Exception ignore) {}
    }

    @PluginMethod
    public void cookieNames(PluginCall call) {
        String all = CookieManager.getInstance().getCookie(call.getString("url", ""));
        JSArray names = new JSArray();
        if (all != null) {
            for (String part : all.split(";")) {
                int eq = part.indexOf('=');
                String name = (eq > 0 ? part.substring(0, eq) : part).trim();
                if (!name.isEmpty()) names.put(name);
            }
        }
        call.resolve(new JSObject().put("names", names));
    }

    // 退出登录：把这个网站存着的 Cookie 全部作废
    @PluginMethod
    public void logout(PluginCall call) {
        String url = call.getString("url", "");
        String domain = call.getString("domain", "");
        CookieManager cm = CookieManager.getInstance();
        String all = cm.getCookie(url);
        if (all != null) {
            for (String part : all.split(";")) {
                int eq = part.indexOf('=');
                String name = (eq > 0 ? part.substring(0, eq) : part).trim();
                if (name.isEmpty()) continue;
                String dead = name + "=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/";
                cm.setCookie(url, dead);
                if (!domain.isEmpty()) cm.setCookie(url, dead + "; Domain=" + domain);
            }
        }
        cm.flush();
        call.resolve();
    }

    // 取一个网页：带上你在登录浏览器里留下的登录状态，网站发回的新 Cookie 也存回去。
    // 跳转自己一步步跟（每一步都带上对应网站的 Cookie），最多跟 5 次。
    @PluginMethod
    public void get(PluginCall call) {
        final String start = call.getString("url", "");
        final boolean follow = call.getBoolean("redirect", true);
        final String method = call.getString("method", "GET");
        final String reqBody = call.getString("data", null);
        final String contentType = call.getString("contentType", "application/json");
        final String referer = call.getString("referer", "");
        String ua0 = call.getString("ua", "");
        if (ua0 == null || ua0.isEmpty()) {
            try { ua0 = android.webkit.WebSettings.getDefaultUserAgent(getContext()); } catch (Throwable ignore) {}
        }
        final String ua = ua0 == null ? "" : ua0;
        final boolean direct = call.getBoolean("direct", false);
        new Thread(() -> {
            CookieManager cm = CookieManager.getInstance();
            try { cm.setAcceptCookie(true); } catch (Throwable ignore) {}
            // direct：开着 VPN 时绕开它直连（小说站走代理常常连不上）。直连没成就照常走下面的老路。
            if (direct && "GET".equalsIgnoreCase(method)) {
                String dhost = "";
                try { dhost = new URL(start).getHost(); } catch (Throwable ignore) {}
                Long bad = directBad.get(dhost);
                if (bad == null || System.currentTimeMillis() - bad > 10 * 60 * 1000) {
                    try {
                        JSObject r = directGet(start, follow, ua, referer, cm);
                        if (r != null) {
                            int st = r.optInt("status", 0);
                            // 直连被拒（403/429/5xx）就别认了，走老路再试一次；正常结果直接用
                            if (!(st == 403 || st == 429 || st >= 500)) { call.resolve(r); return; }
                        }
                    } catch (Throwable t) {
                        directBad.put(dhost, System.currentTimeMillis());   // 这个站直连不通，十分钟内不再试，免得每次白等
                    }
                }
            }
            String url = start;
            try {
                for (int hop = 0; hop < 6; hop++) {
                    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                    try {
                        c.setInstanceFollowRedirects(false);
                        c.setConnectTimeout(15000);
                        c.setReadTimeout(30000);
                        if (!ua.isEmpty()) c.setRequestProperty("User-Agent", ua);
                        c.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/json,*/*;q=0.8");
                        c.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9");
                        if (referer != null && !referer.isEmpty()) c.setRequestProperty("Referer", referer);
                        String cookie = cm.getCookie(url);
                        if (cookie != null && !cookie.isEmpty()) c.setRequestProperty("Cookie", cookie);
                        // 只在第一跳发送请求方法和请求体（后续跳转按 GET 跟）
                        if (hop == 0 && !"GET".equalsIgnoreCase(method)) {
                            c.setRequestMethod(method.toUpperCase());
                            if (reqBody != null) {
                                c.setRequestProperty("Content-Type", contentType);
                                c.setDoOutput(true);
                                byte[] bb = reqBody.getBytes(StandardCharsets.UTF_8);
                                try (OutputStream os = c.getOutputStream()) { os.write(bb); }
                            }
                        }
                        int code = c.getResponseCode();
                        Map<String, List<String>> fields = c.getHeaderFields();
                        for (Map.Entry<String, List<String>> h : fields.entrySet()) {
                            if (h.getKey() != null && h.getKey().equalsIgnoreCase("Set-Cookie")) {
                                for (String v : h.getValue()) cm.setCookie(url, v);
                            }
                        }
                        String location = c.getHeaderField("Location");
                        if (code >= 300 && code < 400 && location != null) {
                            String next = new URL(new URL(url), location).toString();
                            if (follow) {
                                url = next;
                                continue;
                            }
                            call.resolve(new JSObject().put("status", code).put("url", url).put("location", next).put("data", ""));
                            return;
                        }
                        byte[] body;
                        try (InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream()) {
                            body = in == null ? new byte[0] : readAll(in);
                        }
                        cm.flush();
                        call.resolve(new JSObject().put("status", code).put("url", url).put("location", "")
                            .put("data", Base64.encodeToString(body, Base64.NO_WRAP)));
                        return;
                    } finally {
                        c.disconnect();
                    }
                }
                call.reject("跳转太多次了");
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()));
            }
        }).start();
    }

    private static final java.util.concurrent.ConcurrentHashMap<String, Long> directBad = new java.util.concurrent.ConcurrentHashMap<>();

    // 绕开 VPN 的 GET。返回 null 表示「没开 VPN / 绕不了」，调用方照常走；连接失败会抛异常，也由调用方照常再试。
    private JSObject directGet(String start, boolean follow, String ua, String referer, CookieManager cm) throws Exception {
        NetBind.Target t = NetBind.find(getContext());
        if (t == null) return null;
        if (!NetBind.resolvable(new URL(start).getHost())) return null;
        okhttp3.OkHttpClient client = new okhttp3.OkHttpClient.Builder()
            .socketFactory(NetBind.factory(t))
            .proxy(java.net.Proxy.NO_PROXY)          // 不走 VPN 设的系统代理，否则等于没绕
            .followRedirects(false).followSslRedirects(false)
            .connectTimeout(4, java.util.concurrent.TimeUnit.SECONDS)
            .readTimeout(8, java.util.concurrent.TimeUnit.SECONDS)
            .callTimeout(8, java.util.concurrent.TimeUnit.SECONDS)
            .build();
        try {
            String url = start;
            for (int hop = 0; hop < 6; hop++) {
                okhttp3.Request.Builder rb = new okhttp3.Request.Builder().url(url)
                    .header("Accept", "text/html,application/xhtml+xml,application/json,*/*;q=0.8")
                    .header("Accept-Language", "zh-CN,zh;q=0.9");
                if (!ua.isEmpty()) rb.header("User-Agent", ua);
                if (referer != null && !referer.isEmpty()) rb.header("Referer", referer);
                String cookie = cm.getCookie(url);
                if (cookie != null && !cookie.isEmpty()) rb.header("Cookie", cookie);
                try (okhttp3.Response resp = client.newCall(rb.build()).execute()) {
                    int code = resp.code();
                    for (String v : resp.headers("Set-Cookie")) cm.setCookie(url, v);
                    String location = resp.header("Location");
                    if (code >= 300 && code < 400 && location != null) {
                        String next = new URL(new URL(url), location).toString();
                        if (follow) { url = next; continue; }
                        return new JSObject().put("status", code).put("url", url).put("location", next).put("data", "").put("direct", true);
                    }
                    okhttp3.ResponseBody rbody = resp.body();
                    byte[] body = rbody == null ? new byte[0] : rbody.bytes();
                    cm.flush();
                    return new JSObject().put("status", code).put("url", url).put("location", "")
                        .put("data", Base64.encodeToString(body, Base64.NO_WRAP)).put("direct", true);
                }
            }
            throw new Exception("跳转太多次了");
        } finally {
            try { client.connectionPool().evictAll(); client.dispatcher().executorService().shutdown(); } catch (Throwable ignore) {}
        }
    }

    private static byte[] readAll(InputStream in) throws Exception {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[65536];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        return out.toByteArray();
    }

    // 发给别的 App（网盘、文件管理、酒馆等）
    @PluginMethod
    public void share(PluginCall call) {
        try {
            File file = new File(getContext().getCacheDir(), call.getString("name", "未命名"));
            try (OutputStream out = new FileOutputStream(file)) {
                out.write(bytes(call));
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND)
                .setType(call.getString("mime", "application/octet-stream"))
                .putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(Intent.createChooser(send, "发送到"));
            call.resolve();
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    @PluginMethod
    public void open(PluginCall call) {
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(call.getString("url"))));
            call.resolve();
        } catch (Exception e) {
            call.reject("手机上没有能打开这个链接的 App");
        }
    }

    // VIP 章节：用全屏 WebView 打开页面，等 JS 渲染完正文后自动提取并关闭。
    // 隐藏 WebView 拿不到正文（晋江 JS 检查可见性），所以用可见的，用户会短暂看到页面。
    @PluginMethod
    public void getRendered(PluginCall call) {
        final String url = call.getString("url", "");
        final String ua = call.getString("ua", "");
        final int timeout = call.getInt("timeout", 30000);
        // 通用模式：不等晋江的正文节点，页面加载完、稳定一下就把整页带回去。
        // until 是一段 JS 表达式，为真才算页面就绪（比如搜索结果已经出来）；不给就只等 settle 毫秒。
        final boolean generic = call.getBoolean("generic", false);
        final String until = call.getString("until", "");
        final int settle = call.getInt("settle", 1200);
        new Handler(Looper.getMainLooper()).post(() -> {
            android.view.ViewGroup root = (android.view.ViewGroup) getActivity().getWindow().getDecorView();

            // 后台渲染：不再盖遮罩。隐藏 WebView 放在窗口最底层（index 0），
            // 被 App 正常界面整个盖住——看不见、不抢点击、不抢焦点，用户可以照常用 App。
            // 仍挂在窗口上、尺寸正常，晋江页面的脚本才会照常跑完、把正文渲染出来。
            final android.widget.FrameLayout wrap = new android.widget.FrameLayout(getContext());
            wrap.setClickable(false);
            wrap.setFocusable(false);
            wrap.setImportantForAccessibility(android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);

            // 提示文字不再显示（进度在导书卡片里），保留一个未挂载的 TextView 供下面复用签名
            final android.widget.TextView hint = new android.widget.TextView(getContext());

            // App 切到后台时窗口会变「不可见」，网页内核随之把页面当后台页降速，
            // 晋江的正文脚本可能跑不完。这个隐藏 WebView 只用来抓正文，始终按可见处理。
            final WebView wv = new WebView(getContext()) {
                @Override
                protected void onWindowVisibilityChanged(int visibility) {
                    super.onWindowVisibilityChanged(View.VISIBLE);
                }
            };
            wv.setFocusable(false);
            wv.setFocusableInTouchMode(false);
            wrap.addView(wv, new android.widget.FrameLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT));

            root.addView(wrap, 0, new android.view.ViewGroup.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT));

            WebSettings s = wv.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
            s.setDatabaseEnabled(true);
            if (ua != null && !ua.isEmpty()) s.setUserAgentString(ua);
            CookieManager.getInstance().setAcceptCookie(true);
            CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true);

            final boolean[] done = {false};
            final Handler h = new Handler(Looper.getMainLooper());

            Runnable cleanup = () -> {
                try { root.removeView(wrap); } catch (Exception ignore) {}
                try { wv.stopLoading(); wv.destroy(); } catch (Exception ignore) {}
            };

            // 超时：不再直接失败，而是把当前整页 HTML 带回去（base64），
            // 让上层能诊断为什么没抓到正文、并从页面里取到字体。标记 timedout。
            h.postDelayed(() -> {
                if (!done[0]) {
                    done[0] = true;
                    wv.evaluateJavascript(
                        "(function(){try{return btoa(unescape(encodeURIComponent(document.documentElement.outerHTML)))}catch(e){return ''}})()",
                        b64 -> {
                            cleanup.run();
                            String data = b64 == null ? "" : b64;
                            if (data.startsWith("\"") && data.endsWith("\"")) data = data.substring(1, data.length() - 1);
                            call.resolve(new JSObject().put("status", 200).put("timedout", true).put("data", data).put("url", ""));
                        });
                }
            }, timeout);

            wv.setWebChromeClient(new WebChromeClient());
            wv.setWebViewClient(new WebViewClient() {
                @Override
                public void onPageFinished(WebView view, String pageUrl) {
                    if (done[0]) return;
                    if (generic) {
                        h.postDelayed(() -> pollGeneric(wv, call, done, h, until, cleanup), settle);
                        return;
                    }
                    h.postDelayed(() -> pollVip(wv, call, done, h, 0, cleanup, hint), 2000);
                }
            });
            wv.loadUrl(url);
        });
    }

    // 通用渲染：条件满足（或没给条件）就把整页 HTML 带回去；不满足就每半秒再看一次，
    // 一直到 getRendered 里的总超时兜底（超时也会把当时的页面带回去）。
    private void pollGeneric(WebView wv, PluginCall call, boolean[] done, Handler h, String until, Runnable cleanup) {
        if (done[0]) return;
        String cond = (until == null || until.isEmpty()) ? "true" : until;
        String js = "(function(){try{if(!(" + cond + "))return '';"
            + "return btoa(unescape(encodeURIComponent(document.documentElement.outerHTML)))}catch(e){return ''}})()";
        wv.evaluateJavascript(js, b64 -> {
            if (done[0]) return;
            String data = b64 == null ? "" : b64;
            if (data.startsWith("\"") && data.endsWith("\"")) data = data.substring(1, data.length() - 1);
            if (data.isEmpty() || data.equals("null")) {
                h.postDelayed(() -> pollGeneric(wv, call, done, h, until, cleanup), 500);
                return;
            }
            done[0] = true;
            String finalUrl = "";
            try { finalUrl = wv.getUrl(); } catch (Exception ignore) {}
            cleanup.run();
            call.resolve(new JSObject().put("status", 200).put("data", data).put("url", finalUrl == null ? "" : finalUrl));
        });
    }

    private void pollVip(WebView wv, PluginCall call, boolean[] done, Handler h, int attempt, Runnable cleanup, android.widget.TextView hint) {
        if (done[0]) return;
        String js = "(function(){" +
            "var nt=document.querySelector('.noveltext');" +
            "if(!nt)return JSON.stringify({s:'no_el'});" +
            "var t=(nt.textContent||'').replace(/\\s/g,'');" +
            "if(t.length<30)return JSON.stringify({s:'short',l:t.length});" +
            "if(t.indexOf('\\u52a0\\u8f7d\\u4e2d')>=0||t.indexOf('\\u52a0\\u8f7d\\u5931\\u8d25')>=0)return JSON.stringify({s:'loading'});" +
            "if((t.indexOf('\\u8d2d\\u4e70')>=0||t.indexOf('\\u8ba2\\u9605')>=0)&&t.length<200)return JSON.stringify({s:'unbought'});" +
            "return JSON.stringify({s:'ok',html:document.documentElement.outerHTML});" +
            "})()";
        wv.evaluateJavascript(js, value -> {
            if (done[0]) return;
            try {
                if (value == null || value.equals("null")) throw new Exception("null");
                String json = value;
                if (json.startsWith("\"") && json.endsWith("\"")) {
                    json = json.substring(1, json.length() - 1)
                        .replace("\\\"", "\"")
                        .replace("\\n", "\n")
                        .replace("\\t", "\t")
                        .replace("\\u003c", "<")
                        .replace("\\u003e", ">")
                        .replace("\\u0026", "&")
                        .replace("\\\\", "\\");
                }
                org.json.JSONObject obj = new org.json.JSONObject(json);
                String status = obj.optString("s", "");
                if (status.equals("ok")) {
                    done[0] = true;
                    String html = obj.optString("html", "");
                    cleanup.run();
                    call.resolve(new JSObject()
                        .put("status", 200)
                        .put("data", Base64.encodeToString(html.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP))
                        .put("url", ""));
                } else if (status.equals("unbought")) {
                    done[0] = true;
                    cleanup.run();
                    call.resolve(new JSObject().put("status", 200).put("unbought", true).put("data", ""));
                } else if (attempt < 35) {
                    final int a = attempt;
                    new Handler(Looper.getMainLooper()).post(() -> {
                        try { hint.setText("正在加载 VIP 正文…（" + (a+1) + "）"); } catch(Exception ignore){}
                    });
                    h.postDelayed(() -> pollVip(wv, call, done, h, attempt + 1, cleanup, hint), 800);
                } else {
                    done[0] = true;
                    cleanup.run();
                    call.reject("等了很久，页面里没有出现正文");
                }
            } catch (Exception e) {
                if (attempt < 35) {
                    h.postDelayed(() -> pollVip(wv, call, done, h, attempt + 1, cleanup, hint), 800);
                } else {
                    done[0] = true;
                    cleanup.run();
                    call.reject("提取失败：" + e.getMessage());
                }
            }
        });
    }

}
