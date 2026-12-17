package cn.sunmanxu.moviesmx.phone;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * SAF（系统文件选择器）桥：
 * - 选云同步文件夹（可持久授权）
 * - 备份导出 / 导入
 * - 本地视频文件选择（可持久授权）
 */
@CapacitorPlugin(name = "Storage")
public class StoragePlugin extends Plugin {

    private static final String[] CHILD_COLS = new String[]{
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME
    };

    @PluginMethod
    public void pickFolder(PluginCall call) {
        try {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                    | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                    | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            startActivityForResult(call, i, "folderResult");
        } catch (Throwable t) {
            call.resolve(err("打不开文件夹选择器：" + t.getMessage()));
        }
    }

    @ActivityCallback
    private void folderResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.resolve(err("已取消"));
            return;
        }
        Uri uri = result.getData().getData();
        if (uri == null) {
            call.resolve(err("没有拿到文件夹"));
            return;
        }
        try {
            getContext().getContentResolver().takePersistableUriPermission(
                    uri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (Throwable ignore) {}
        JSObject r = new JSObject();
        r.put("ok", true);
        r.put("uri", uri.toString());
        r.put("name", displayName(uri, "已选文件夹"));
        call.resolve(r);
    }

    /** 检查授权的同步文件夹还能不能读写（卸载/清数据后权限可能失效） */
    @PluginMethod
    public void folderStatus(PluginCall call) {
        String s = call.getString("uri", "");
        JSObject r = new JSObject();
        if (s == null || s.isEmpty()) {
            r.put("ok", false);
            call.resolve(r);
            return;
        }
        try {
            Uri tree = Uri.parse(s);
            ContentResolver cr = getContext().getContentResolver();
            String rootId = DocumentsContract.getTreeDocumentId(tree);
            if (rootId == null) {
                r.put("ok", false);
            } else {
                r.put("ok", true);
                r.put("name", displayName(tree, "同步文件夹"));
            }
        } catch (Throwable t) {
            r.put("ok", false);
            r.put("error", t.getMessage());
        }
        call.resolve(r);
    }

    private String findChildDocId(Uri tree, String name) {
        try {
            ContentResolver cr = getContext().getContentResolver();
            String rootId = DocumentsContract.getTreeDocumentId(tree);
            Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, rootId);
            try (Cursor c = cr.query(children, CHILD_COLS, null, null, null)) {
                if (c != null) {
                    while (c.moveToNext()) {
                        String n = c.getString(1);
                        if (name.equals(n)) return c.getString(0);
                    }
                }
            }
        } catch (Throwable ignore) {}
        return null;
    }

    private Uri docUri(Uri tree, String docId) {
        return DocumentsContract.buildDocumentUriUsingTree(tree, docId);
    }

    /** 从同步文件夹里读一个文本文件；不存在返回 ok=false */
    @PluginMethod
    public void readTreeText(PluginCall call) {
        String treeS = call.getString("uri", "");
        String name = call.getString("name", "");
        JSObject r = new JSObject();
        try {
            Uri tree = Uri.parse(treeS);
            String docId = findChildDocId(tree, name);
            if (docId == null) {
                r.put("ok", false);
                r.put("missing", true);
                call.resolve(r);
                return;
            }
            ContentResolver cr = getContext().getContentResolver();
            try (InputStream in = cr.openInputStream(docUri(tree, docId))) {
                if (in == null) throw new Exception("打开文件失败");
                r.put("ok", true);
                r.put("content", readAll(in));
            }
        } catch (Throwable t) {
            r.put("ok", false);
            r.put("error", t.getMessage());
        }
        call.resolve(r);
    }

    /** 写入同步文件夹中的文本文件；不存在就创建，存在就覆盖 */
    @PluginMethod
    public void writeTreeText(PluginCall call) {
        String treeS = call.getString("uri", "");
        String name = call.getString("name", "");
        String content = call.getString("content", "");
        JSObject r = new JSObject();
        try {
            Uri tree = Uri.parse(treeS);
            ContentResolver cr = getContext().getContentResolver();
            String docId = findChildDocId(tree, name);
            Uri doc;
            if (docId == null) {
                String rootId = DocumentsContract.getTreeDocumentId(tree);
                Uri parent = DocumentsContract.buildDocumentUriUsingTree(tree, rootId);
                doc = DocumentsContract.createDocument(cr, parent, "application/json", name);
                if (doc == null) throw new Exception("无法创建 " + name);
            } else {
                doc = docUri(tree, docId);
            }
            try (OutputStream out = cr.openOutputStream(doc, "wt")) {
                if (out == null) throw new Exception("无法写入 " + name);
                out.write(content.getBytes(StandardCharsets.UTF_8));
                out.flush();
            }
            r.put("ok", true);
        } catch (Throwable t) {
            r.put("ok", false);
            r.put("error", t.getMessage());
        }
        call.resolve(r);
    }

    /** 导出文本：系统「另存为」 */
    @PluginMethod
    public void saveText(PluginCall call) {
        try {
            String name = call.getString("name", "backup.json");
            String mime = call.getString("mime", "application/json");
            Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType(mime);
            i.putExtra(Intent.EXTRA_TITLE, name);
            startActivityForResult(call, i, "saveTextResult");
        } catch (Throwable t) {
            call.resolve(err("打不开保存窗口：" + t.getMessage()));
        }
    }

    @ActivityCallback
    private void saveTextResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.resolve(err("已取消"));
            return;
        }
        Uri uri = result.getData().getData();
        if (uri == null) {
            call.resolve(err("没有拿到保存位置"));
            return;
        }
        String content = call.getString("content", "");
        try {
            try (OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")) {
                if (out == null) throw new Exception("无法写入");
                out.write(content.getBytes(StandardCharsets.UTF_8));
                out.flush();
            }
            JSObject r = new JSObject();
            r.put("ok", true);
            r.put("uri", uri.toString());
            r.put("name", displayName(uri, call.getString("name", "backup.json")));
            call.resolve(r);
        } catch (Throwable t) {
            call.resolve(err("写入失败：" + t.getMessage()));
        }
    }

    /** 选择要导入的文件（任意文本/JSON） */
    @PluginMethod
    public void pickFile(PluginCall call) {
        try {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType(call.getString("mime", "*/*"));
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(call, i, "pickFileResult");
        } catch (Throwable t) {
            call.resolve(err("打不开文件选择器：" + t.getMessage()));
        }
    }

    @ActivityCallback
    private void pickFileResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.resolve(err("已取消"));
            return;
        }
        Uri uri = result.getData().getData();
        if (uri == null) {
            call.resolve(err("没有拿到文件"));
            return;
        }
        JSObject r = new JSObject();
        try {
            getContext().getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Throwable ignore) {}
        r.put("ok", true);
        r.put("uri", uri.toString());
        r.put("name", displayName(uri, "文件"));
        r.put("size", fileSize(uri));
        r.put("mime", getContext().getContentResolver().getType(uri));
        call.resolve(r);
    }

    /** 读取已授权 URI 的文本内容 */
    @PluginMethod
    public void readUriText(PluginCall call) {
        String s = call.getString("uri", "");
        JSObject r = new JSObject();
        try {
            try (InputStream in = getContext().getContentResolver().openInputStream(Uri.parse(s))) {
                if (in == null) throw new Exception("打不开文件");
                r.put("ok", true);
                r.put("content", readAll(in));
            }
        } catch (Throwable t) {
            r.put("ok", false);
            r.put("error", t.getMessage());
        }
        call.resolve(r);
    }

    /** 选择本地视频：拿到持久读取权限的 content:// URI */
    @PluginMethod
    public void pickVideo(PluginCall call) {
        try {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("video/*");
            i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            startActivityForResult(call, i, "pickVideoResult");
        } catch (Throwable t) {
            call.resolve(err("打不开视频选择器：" + t.getMessage()));
        }
    }

    @ActivityCallback
    private void pickVideoResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.resolve(err("已取消"));
            return;
        }
        Intent data = result.getData();
        JSObject r = new JSObject();
        try {
            org.json.JSONArray items = new org.json.JSONArray();
            ContentResolver cr = getContext().getContentResolver();
            if (data.getClipData() != null) {
                for (int i = 0; i < data.getClipData().getItemCount(); i++) {
                    Uri u = data.getClipData().getItemAt(i).getUri();
                    items.put(videoObj(u, cr));
                }
            } else if (data.getData() != null) {
                items.put(videoObj(data.getData(), cr));
            }
            r.put("ok", items.length() > 0);
            r.put("items", items);
            if (items.length() == 0) r.put("error", "没有选择视频");
        } catch (Throwable t) {
            r.put("ok", false);
            r.put("error", t.getMessage());
        }
        call.resolve(r);
    }

    private JSObject videoObj(Uri u, ContentResolver cr) {
        try {
            cr.takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Throwable ignore) {}
        JSObject it = new JSObject();
        it.put("uri", u.toString());
        it.put("name", displayName(u, "本地视频"));
        it.put("size", fileSize(u));
        String mime = cr.getType(u);
        it.put("mime", mime == null ? "video/*" : mime);
        return it;
    }

    private JSObject err(String msg) {
        JSObject r = new JSObject();
        r.put("ok", false);
        r.put("error", msg == null ? "操作失败" : msg);
        return r;
    }

    private String displayName(Uri uri, String fallback) {
        try (Cursor c = getContext().getContentResolver().query(
                uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                String n = c.getString(0);
                if (n != null && !n.isEmpty()) return n;
            }
        } catch (Throwable ignore) {}
        String last = uri.getLastPathSegment();
        if (last == null) return fallback;
        int slash = last.lastIndexOf('/');
        return slash >= 0 ? last.substring(slash + 1) : last;
    }

    private long fileSize(Uri uri) {
        try (Cursor c = getContext().getContentResolver().query(
                uri, new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getLong(0);
        } catch (Throwable ignore) {}
        return 0;
    }

    private String readAll(InputStream in) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        return bos.toString(StandardCharsets.UTF_8.name());
    }
}