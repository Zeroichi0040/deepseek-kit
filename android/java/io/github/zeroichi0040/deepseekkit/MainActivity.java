package io.github.zeroichi0040.deepseekkit;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

public class MainActivity extends Activity {
    private static final String HOME = "https://chat.deepseek.com/";
    private static final int PICK = 1, SAVE = 2;
    private WebView web;
    private String kit;
    private ValueCallback<Uri[]> picking;
    private byte[] pendingSave;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        kit = readAsset("kit.js");
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        CookieManager.getInstance().setAcceptCookie(true);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                Uri u = Uri.parse(url);
                String host = u.getHost() == null ? "" : u.getHost();
                if ("https".equals(u.getScheme()) && (host.equals("deepseek.com") || host.endsWith(".deepseek.com"))) return false;
                try {
                    String scheme = u.getScheme();
                    if ("https".equals(scheme) || "http".equals(scheme) || "mailto".equals(scheme))
                        startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (ActivityNotFoundException ignored) { }
                return true;
            }

            @Override
            public void onPageFinished(final WebView view, String url) {
                if (url == null || !url.startsWith(HOME)) return;
                view.evaluateJavascript(kit, new ValueCallback<String>() {
                    @Override public void onReceiveValue(String ignored) { openSavePort(view); }
                });
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (picking != null) picking.onReceiveValue(null);
                picking = callback;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try {
                    startActivityForResult(i, PICK);
                } catch (ActivityNotFoundException e) {
                    picking = null;
                    return false;
                }
                return true;
            }
        });

        if (state == null || web.restoreState(state) == null) web.loadUrl(HOME);
    }

    // Only the top-level page receives this port, never a widget iframe.
    private void openSavePort(WebView view) {
        WebMessagePort[] ports = view.createWebMessageChannel();
        ports[0].setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override
            public void onMessage(WebMessagePort p, WebMessage message) {
                try {
                    JSONObject o = new JSONObject(message.getData());
                    pendingSave = Base64.decode(o.getString("data"), Base64.DEFAULT);
                    Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    String type = o.optString("type");
                    i.setType(type.isEmpty() ? "application/octet-stream" : type);
                    i.putExtra(Intent.EXTRA_TITLE, o.getString("name"));
                    startActivityForResult(i, SAVE);
                } catch (Exception e) {
                    toast("Could not save the file");
                }
            }
        });
        view.postWebMessage(new WebMessage("dck-port", new WebMessagePort[] { ports[1] }), Uri.parse("https://chat.deepseek.com"));
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request == PICK && picking != null) {
            Uri[] uris = null;
            if (result == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    uris = new Uri[data.getClipData().getItemCount()];
                    for (int i = 0; i < uris.length; i++) uris[i] = data.getClipData().getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    uris = new Uri[] { data.getData() };
                }
            }
            picking.onReceiveValue(uris);
            picking = null;
        } else if (request == SAVE) {
            if (result == RESULT_OK && data != null && data.getData() != null && pendingSave != null) {
                try (OutputStream out = getContentResolver().openOutputStream(data.getData())) {
                    out.write(pendingSave);
                    toast("Saved");
                } catch (Exception e) {
                    toast("Could not save the file");
                }
            }
            pendingSave = null;
        }
    }

    // Back closes the Kit drawer first, then goes back in the chat, then leaves the app.
    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(function(){var d=document.querySelector('#dck-drawer.open');if(!d)return false;d.classList.remove('open');return true})()",
                new ValueCallback<String>() {
                    @Override public void onReceiveValue(String closed) {
                        if ("true".equals(closed)) return;
                        if (web.canGoBack()) web.goBack(); else finish();
                    }
                });
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    private void toast(String text) {
        Toast.makeText(this, text, Toast.LENGTH_SHORT).show();
    }

    private String readAsset(String name) {
        try (InputStream in = getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] b = new byte[8192];
            for (int n; (n = in.read(b)) > 0;) out.write(b, 0, n);
            return out.toString("UTF-8");
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
