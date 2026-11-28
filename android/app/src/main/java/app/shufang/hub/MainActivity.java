package app.shufang.hub;

import android.content.ClipData;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AppToolsPlugin.class);
        registerPlugin(TomatoEnginePlugin.class);
        super.onCreate(savedInstanceState);
        // 界面是被系统「恢复」出来的（进程被杀后回来等），带的是上次已经收过的旧分享，不再收
        if (savedInstanceState == null) handleShare(getIntent());
        else { try { getIntent().putExtra("sf_done", true); } catch (Throwable ignore) {} }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleShare(intent);
    }

    // 别的应用把 txt「分享 / 用书房打开」过来：先把文件抄进 App 自己的临时目录
    // （对方给的读取许可是一次性的），再通知页面去收，页面收到后直接放进书架。
    private void handleShare(final Intent intent) {
        if (intent == null) return;
        final String action = intent.getAction();
        if (!(Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action) || Intent.ACTION_VIEW.equals(action))) return;
        // 从「最近任务」重新点开时，系统会把当初那次分享原样再给一遍——那是旧的，不收
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        try {
            // 同一个 Intent 只收一次（转屏等重建界面时系统会把旧 Intent 再给一遍）
            if (intent.getBooleanExtra("sf_done", false)) return;
            intent.putExtra("sf_done", true);
        } catch (Throwable t) {
            return;   // 对方塞了读不懂的东西，放弃这次分享，别把 App 弄崩
        }

        final List<Uri> uris = new ArrayList<>();
        try {
            if (Intent.ACTION_VIEW.equals(action)) {
                if (intent.getData() != null) uris.add(intent.getData());
            } else if (Intent.ACTION_SEND.equals(action)) {
                Uri u = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (u != null) uris.add(u);
            } else {
                ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (list != null) for (Uri u : list) if (u != null) uris.add(u);
            }
            if (uris.isEmpty()) {
                ClipData cd = intent.getClipData();
                if (cd != null) for (int i = 0; i < cd.getItemCount(); i++) {
                    Uri u = cd.getItemAt(i).getUri();
                    if (u != null) uris.add(u);
                }
            }
        } catch (Throwable ignore) {}
        CharSequence et = null; String sj = null;
        try { et = intent.getCharSequenceExtra(Intent.EXTRA_TEXT); sj = intent.getStringExtra(Intent.EXTRA_SUBJECT); } catch (Throwable ignore) {}
        final CharSequence extraText = et;
        final String subject = sj;
        if (uris.isEmpty() && (extraText == null || extraText.length() == 0)) return;

        new Thread(() -> {
            File dir = new File(getCacheDir(), "shared");
            dir.mkdirs();
            // 顺手清掉一天前没被收走的旧临时文件
            try {
                File[] old = dir.listFiles();
                if (old != null) for (File f : old) if (System.currentTimeMillis() - f.lastModified() > 24L * 3600 * 1000) f.delete();
            } catch (Throwable ignore) {}
            final long MAX = 30L * 1024 * 1024;   // txt 小说到不了这么大；再大的过不了页面这一关
            for (Uri u : uris) {
                String name = displayName(u);
                File out = new File(dir, System.currentTimeMillis() + "_" + Math.abs(u.toString().hashCode()) + ".bin");
                try {
                    long total = 0;
                    try (InputStream in = getContentResolver().openInputStream(u); FileOutputStream os = new FileOutputStream(out)) {
                        if (in == null) throw new Exception("打不开这个文件");
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = in.read(buf)) > 0) {
                            total += n;
                            if (total > MAX) throw new Exception("文件太大了（超过 30MB）");
                            os.write(buf, 0, n);
                        }
                    }
                    AppToolsPlugin.addShared(new JSObject().put("name", name).put("path", out.getAbsolutePath()).put("size", out.length()));
                } catch (Throwable t) {
                    try { out.delete(); } catch (Throwable ignore) {}
                    AppToolsPlugin.addShared(new JSObject().put("name", name).put("error", String.valueOf(t.getMessage())));
                }
            }
            if (uris.isEmpty()) {
                AppToolsPlugin.addShared(new JSObject().put("name", subject == null ? "" : subject).put("text", extraText.toString()));
            }
            // 页面已经在跑就马上通知；刚启动的话页面加载完会自己来问
            runOnUiThread(() -> {
                try { if (getBridge() != null) getBridge().triggerWindowJSEvent("sfShared"); } catch (Throwable ignore) {}
            });
        }).start();
    }

    private String displayName(Uri u) {
        if (u == null) return "未命名.txt";
        String name = null;
        try (Cursor c = getContentResolver().query(u, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (Throwable ignore) {}
        if (name == null || name.isEmpty()) name = u.getLastPathSegment();
        return name == null ? "未命名.txt" : name;
    }
}
