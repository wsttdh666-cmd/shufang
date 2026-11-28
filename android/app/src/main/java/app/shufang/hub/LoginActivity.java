package app.shufang.hub;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

// 登录用的浏览器：只打开平台的网页让你自己登录，不往页面里放任何东西。
// 登录状态（Cookie）存在 App 里，导书下载时带上它，所以登录一次就够，直到网站让它过期。
public class LoginActivity extends Activity {
    private WebView web;

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    private Button button(String text, View.OnClickListener onClick) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setPadding(dp(12), 0, dp(12), 0);
        b.setOnClickListener(onClick);
        return b;
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.WHITE);

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(6), dp(2), dp(6), dp(2));
        bar.addView(button("后退", v -> { if (web.canGoBack()) web.goBack(); }));
        bar.addView(button("刷新", v -> web.reload()));
        View gap = new View(this);
        bar.addView(gap, new LinearLayout.LayoutParams(0, 1, 1f));
        // 抓取模式（搜书用）：右上角按钮变成「下载这本书」，点了把当前页面整页带回 App
        final String grabLabel = getIntent().getStringExtra("grab");
        if (grabLabel != null && !grabLabel.isEmpty()) {
            grabMode = true;
            bar.addView(button("关闭", v -> finish()));
            Button go = button(grabLabel, v -> grabAndFinish());
            go.setTextColor(Color.WHITE);
            go.setBackgroundColor(Color.rgb(88, 101, 242));
            bar.addView(go);
        } else {
            bar.addView(button("登录好了", v -> finish()));
        }
        root.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView tip = new TextView(this);
        tip.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tip.setTextColor(Color.rgb(60, 66, 80));
        tip.setBackgroundColor(Color.rgb(238, 240, 244));
        tip.setPadding(dp(12), dp(8), dp(12), dp(8));
        String hint = getIntent().getStringExtra("hint");
        tip.setText(hint == null || hint.isEmpty() ? "在下面正常登录。登录成功后点右上角“登录好了”。" : hint);
        root.addView(tip, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        web = new WebView(this);
        root.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets b = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            v.setPadding(b.left, b.top, b.right, b.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        // 和导书下载用同一个浏览器标识，网站看到的是同一个"设备"
        String ua = getIntent().getStringExtra("ua");
        if (ua != null && !ua.isEmpty()) s.setUserAgentString(ua);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String pageUrl) {
                // 抓取模式：记住第一个真正打开的站，之后不许页面把你拐去别的站（小说站常见的广告跳转）
                if (grabMode && homeSite == null && pageUrl != null && pageUrl.startsWith("http")) {
                    try { homeSite = site(Uri.parse(pageUrl).getHost()); } catch (Exception ignore) {}
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme() == null ? "" : uri.getScheme();
                if (grabMode && !(scheme.equals("http") || scheme.equals("https"))) return true;   // 抓取模式不跳去别的 App
                if (grabMode && homeSite != null && request.isForMainFrame()) {
                    String to = site(uri.getHost());
                    // 页面自己（不是你点的）要跳去别的站：多半是广告，拦下并说一声；你亲手点的链接照常放行
                    if (to != null && !to.equals(homeSite) && !request.hasGesture()) {
                        try { android.widget.Toast.makeText(LoginActivity.this, "已拦下一次自动跳转：" + uri.getHost(), android.widget.Toast.LENGTH_SHORT).show(); } catch (Exception ignore) {}
                        return true;
                    }
                }
                if (scheme.equals("http") || scheme.equals("https")) return false;
                // 微信、QQ 登录这类会跳到别的 App
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception e) {
                    // 手机上没有对应的 App，就留在原页面
                }
                return true;
            }
        });
        String url = getIntent().getStringExtra("url");
        web.loadUrl(url == null || url.isEmpty() ? "https://www.jjwxc.net/" : url);
    }

    private boolean grabbing = false;
    private boolean grabMode = false;
    private String homeSite = null;

    // 取域名的最后两段当作「同一个站」的标记：www.abc.cc 和 m.abc.cc 算同一个站
    private static String site(String host) {
        if (host == null) return null;
        String[] p = host.toLowerCase().split("\\.");
        if (p.length <= 2) return host.toLowerCase();
        return p[p.length - 2] + "." + p[p.length - 1];
    }

    // 把当前页面（就是你眼前看到的这一页）的网址和整页内容交回给 App
    private void grabAndFinish() {
        if (grabbing) return;
        grabbing = true;
        final String pageUrl = web.getUrl();
        web.evaluateJavascript(
            "(function(){try{return btoa(unescape(encodeURIComponent(document.documentElement.outerHTML)))}catch(e){return ''}})()",
            b64 -> {
                String data = b64 == null ? "" : b64;
                if (data.startsWith("\"") && data.endsWith("\"")) data = data.substring(1, data.length() - 1);
                if (data.equals("null")) data = "";
                AppToolsPlugin.finishBrowse(data, pageUrl == null ? "" : pageUrl);
                finish();
            });
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    // 离开时马上把登录状态写进手机
    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onDestroy() {
        CookieManager.getInstance().flush();
        if (getIntent().getStringExtra("grab") != null) AppToolsPlugin.finishBrowse(null, "");   // 没点下载就关了
        web.destroy();
        super.onDestroy();
    }
}
