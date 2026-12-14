package sa.mngha.htms.cardiaclab;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/**
 * Cardiac Lab — the HTMS-Cardiac website in an Android app.
 *
 * The app opens the live website, so it always shows the same data and the
 * newest version as the website itself. On top of a plain browser it adds:
 *  · camera access for barcode scanning,
 *  · picking files for attachments,
 *  · saving exported Excel files to Downloads,
 *  · printing stickers and reports through Android printing,
 *  · printing stickers straight to a Honeywell RP2 over Bluetooth (no dialog),
 *  · a friendly page when there is no connection.
 * The built-in Honeywell scanner needs nothing here: set it to type the code
 * as keyboard input (plus Enter) and it works in the HTM/SN fields.
 */
public class MainActivity extends AppCompatActivity {

    static final String SITE = "https://htmscardiac-lab.github.io/HCC/";
    static final String SITE_HOST = "htmscardiac-lab.github.io";

    private static final int REQ_CAMERA = 11;
    private static final int REQ_FILES = 12;
    private static final int REQ_BT = 13;

    /** Standard serial-port profile used by Bluetooth label printers. */
    private static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private String[] pendingBt;             // {mac, data, callbackId} waiting for permission

    private WebView web;
    private PermissionRequest pendingPermission;
    private ValueCallback<Uri[]> pendingFiles;
    private WebView printView;              // kept alive while a print job is prepared
    private boolean showingOffline = false;

    // Runs inside every page: routes file saving and printing to the app.
    private static final String HOOKS =
        "(function(){if(window.__labHooks)return;window.__labHooks=true;window.CardiacLabApp=true;" +
        // Excel and other generated files: <a download href=blob:...>.click()
        "var oc=HTMLAnchorElement.prototype.click;" +
        "HTMLAnchorElement.prototype.click=function(){var h=this.href||'';" +
        " if(this.hasAttribute('download')&&(h.indexOf('blob:')===0||h.indexOf('data:')===0)){" +
        "  var n=this.getAttribute('download')||'download';" +
        "  fetch(h).then(function(r){return r.blob();}).then(function(b){var fr=new FileReader();" +
        "   fr.onload=function(){AndroidBridge.saveFile(n,String(fr.result));};fr.readAsDataURL(b);});return;}" +
        " return oc.apply(this,arguments);};" +
        // Printing: the site prints from a hidden frame; send its page to Android printing
        "var pf=function(f){try{var w=f.contentWindow;if(!w||w.__labPrint)return;w.__labPrint=true;" +
        " w.print=function(){try{AndroidBridge.printHtml('<!DOCTYPE html>'+f.contentDocument.documentElement.outerHTML);}catch(e){}};}catch(e){}};" +
        "new MutationObserver(function(ms){ms.forEach(function(m){m.addedNodes.forEach(function(n){if(n.tagName==='IFRAME')pf(n);});});})" +
        ".observe(document.documentElement,{childList:true,subtree:true});" +
        "window.print=function(){AndroidBridge.printHtml('<!DOCTYPE html>'+document.documentElement.outerHTML);};" +
        "})();";

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        web = new WebView(this);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);           // keeps the sign-in between launches
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setTextZoom(100);
        s.setUserAgentString(s.getUserAgentString() + " CardiacLabApp/" + BuildConfigVersion.NAME);
        CookieManager.getInstance().setAcceptCookie(true);

        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());

        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else web.loadUrl(SITE);
    }

    @Override
    protected void onSaveInstanceState(@NonNull Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (!showingOffline && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    // ── Pages ─────────────────────────────────────────────────────────────
    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (SITE_HOST.equalsIgnoreCase(u.getHost())) return false;   // our site: stay in the app
            // Anything else (an attachment link, an outside page): open outside
            try { startActivity(new Intent(Intent.ACTION_VIEW, u)); }
            catch (Exception e) { toast("No app can open this link."); }
            return true;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (url != null && url.startsWith("https://")) {
                showingOffline = false;
                view.evaluateJavascript(HOOKS, null);
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
            if (req.isForMainFrame()) showOffline();
        }
    }

    private void showOffline() {
        showingOffline = true;
        String html = "<html><head><meta name=viewport content='width=device-width,initial-scale=1'>" +
            "<style>body{font-family:sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;" +
            "height:100vh;margin:0;background:#f3f5f3;color:#1e3a24;text-align:center;padding:24px;box-sizing:border-box}" +
            "h2{margin:0 0 8px}p{color:#5f6b66;margin:0 0 22px}button{background:#1e3a24;color:#fff;border:0;" +
            "border-radius:10px;padding:13px 28px;font-size:16px;font-weight:600}</style></head><body>" +
            "<h2>No connection</h2><p>Check the Wi-Fi, then try again.</p>" +
            "<button onclick='AndroidBridge.retry()'>Try again</button></body></html>";
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    // ── Camera and file picking ───────────────────────────────────────────
    private class Chrome extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            runOnUiThread(() -> {
                boolean wantsCamera = false;
                for (String r : request.getResources())
                    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) wantsCamera = true;
                if (!wantsCamera) { request.deny(); return; }
                if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA)
                        == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                } else {
                    pendingPermission = request;
                    ActivityCompat.requestPermissions(MainActivity.this,
                        new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
                }
            });
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (pendingFiles != null) pendingFiles.onReceiveValue(null);
            pendingFiles = callback;
            try {
                Intent i = params.createIntent();
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE)
                    i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                startActivityForResult(i, REQ_FILES);
            } catch (Exception e) {
                pendingFiles = null;
                toast("No app can pick files on this device.");
                return false;
            }
            return true;
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, @NonNull String[] perms, @NonNull int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == REQ_BT && pendingBt != null) {
            String[] job = pendingBt;
            pendingBt = null;
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED)
                sendToPrinter(job[0], job[1], job[2]);
            else printDone(job[2], false, "Bluetooth permission was not allowed");
            return;
        }
        if (code == REQ_CAMERA && pendingPermission != null) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED)
                pendingPermission.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            else pendingPermission.deny();
            pendingPermission = null;
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == REQ_FILES && pendingFiles != null) {
            Uri[] picked = null;
            if (result == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int n = data.getClipData().getItemCount();
                    picked = new Uri[n];
                    for (int k = 0; k < n; k++) picked[k] = data.getClipData().getItemAt(k).getUri();
                } else if (data.getData() != null) {
                    picked = new Uri[]{data.getData()};
                }
            }
            pendingFiles.onReceiveValue(picked);
            pendingFiles = null;
        }
    }

    // ── Bridge used by the injected page script ───────────────────────────
    private class Bridge {
        @JavascriptInterface
        public void retry() { runOnUiThread(() -> web.loadUrl(SITE)); }

        /** Save a generated file (Excel export) to Downloads. */
        @JavascriptInterface
        public void saveFile(String name, String dataUrl) {
            try {
                int comma = dataUrl.indexOf(',');
                String meta = comma > 0 ? dataUrl.substring(5, comma) : "";
                String mime = meta.contains(";") ? meta.substring(0, meta.indexOf(';')) : meta;
                if (mime.isEmpty()) mime = "application/octet-stream";
                byte[] bytes = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT);
                String safe = name.replaceAll("[\\\\/:*?\"<>|]", "_");

                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues cv = new ContentValues();
                    cv.put(MediaStore.Downloads.DISPLAY_NAME, safe);
                    cv.put(MediaStore.Downloads.MIME_TYPE, mime);
                    cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                    if (uri == null) throw new Exception("no uri");
                    try (OutputStream os = getContentResolver().openOutputStream(uri)) { os.write(bytes); }
                    toast("Saved to Downloads: " + safe);
                } else {
                    File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    File f = new File(dir, safe);
                    try (FileOutputStream os = new FileOutputStream(f)) { os.write(bytes); }
                    toast("Saved: " + f.getAbsolutePath());
                }
            } catch (Exception e) {
                toast("Could not save the file.");
            }
        }

        /** Send label commands (ZPL) straight to a Bluetooth printer. */
        @JavascriptInterface
        public void btPrint(String mac, String data, String cbId) {
            if (mac == null || !BluetoothAdapter.checkBluetoothAddress(mac)) {
                printDone(cbId == null ? "" : cbId, false, "Printer address is not valid");
                return;
            }
            if (Build.VERSION.SDK_INT >= 31 && ContextCompat.checkSelfPermission(MainActivity.this,
                    Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
                pendingBt = new String[]{mac, data, cbId};
                runOnUiThread(() -> ActivityCompat.requestPermissions(MainActivity.this,
                    new String[]{Manifest.permission.BLUETOOTH_CONNECT}, REQ_BT));
                return;
            }
            sendToPrinter(mac, data, cbId);
        }

        /** Print a page (stickers, reports) through Android printing. */
        @JavascriptInterface
        public void printHtml(String html) {
            runOnUiThread(() -> {
                printView = new WebView(MainActivity.this);
                printView.getSettings().setJavaScriptEnabled(false);
                printView.setWebViewClient(new WebViewClient() {
                    @Override
                    public void onPageFinished(WebView v, String url) {
                        PrintManager pm = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                        String job = getString(R.string.app_name) + " print";
                        pm.print(job, v.createPrintDocumentAdapter(job),
                            new PrintAttributes.Builder().build());
                    }
                });
                printView.loadDataWithBaseURL(SITE, html, "text/html", "utf-8", null);
            });
        }
    }

    // ── Direct Bluetooth printing ─────────────────────────────────────────
    @SuppressLint("MissingPermission")
    private void sendToPrinter(String mac, String data, String cbId) {
        new Thread(() -> {
            BluetoothSocket sock = null;
            try {
                BluetoothManager bm = (BluetoothManager) getSystemService(Context.BLUETOOTH_SERVICE);
                BluetoothAdapter ad = bm == null ? null : bm.getAdapter();
                if (ad == null) throw new Exception("This phone has no Bluetooth");
                if (!ad.isEnabled()) throw new Exception("Bluetooth is off — turn it on and try again");
                BluetoothDevice dev = ad.getRemoteDevice(mac);
                try {
                    sock = dev.createRfcommSocketToServiceRecord(SPP);
                    sock.connect();
                } catch (Exception first) {
                    try { if (sock != null) sock.close(); } catch (Exception ignored) {}
                    sock = dev.createInsecureRfcommSocketToServiceRecord(SPP);
                    sock.connect();
                }
                OutputStream os = sock.getOutputStream();
                os.write(data.getBytes(StandardCharsets.UTF_8));
                os.flush();
                Thread.sleep(600);          // let the last bytes leave before closing
                printDone(cbId, true, "");
            } catch (Exception e) {
                String m = e.getMessage();
                printDone(cbId, false, m == null || m.isEmpty() ? "printer not reachable" : m);
            } finally {
                try { if (sock != null) sock.close(); } catch (Exception ignored) {}
            }
        }).start();
    }

    private void printDone(String cbId, boolean ok, String msg) {
        String safeId = cbId.replaceAll("[^A-Za-z0-9_]", "");
        String safeMsg = msg.replace("\\", "\\\\").replace("'", "\\'").replace("\n", " ");
        runOnUiThread(() -> web.evaluateJavascript(
            "window.__hccPrintDone&&window.__hccPrintDone('" + safeId + "'," + ok + ",'" + safeMsg + "')", null));
    }

    private void toast(String msg) {
        runOnUiThread(() -> Toast.makeText(this, msg, Toast.LENGTH_LONG).show());
    }
}
