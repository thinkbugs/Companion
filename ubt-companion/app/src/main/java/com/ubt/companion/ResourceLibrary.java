package com.ubt.companion;

import android.content.Context;
import android.database.Cursor;
import android.net.Uri;

import java.io.File;

import org.json.JSONArray;
import org.json.JSONObject;

/** Full robot resource catalog read from the built-in action provider. */
public final class ResourceLibrary {
    private static final String BASE = "content://com.ubtrobot.providers.action/";

    private ResourceLibrary() {
    }

    public static String table(String type) {
        if ("behavior".equals(type)) {
            return "behavior";
        }
        if ("express".equals(type) || "expression".equals(type)) {
            return "express";
        }
        return "action";
    }

    public static JSONArray list(Context ctx, String type, String query) {
        JSONArray out = new JSONArray();
        Cursor c = null;
        try {
            Uri uri = Uri.parse(BASE + table(type));
            c = ctx.getContentResolver().query(uri, null, null, null, null);
            if (c == null) {
                return out;
            }
            String[] cols = c.getColumnNames();
            String q = query == null ? "" : query.trim().toLowerCase();
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                StringBuilder haystack = new StringBuilder();
                for (int i = 0; i < cols.length; i++) {
                    int t = c.getType(i);
                    if (t == Cursor.FIELD_TYPE_INTEGER) {
                        long v = c.getLong(i);
                        o.put(cols[i], v);
                        haystack.append(v).append(' ');
                    } else if (t == Cursor.FIELD_TYPE_FLOAT) {
                        double v = c.getDouble(i);
                        o.put(cols[i], v);
                        haystack.append(v).append(' ');
                    } else if (t == Cursor.FIELD_TYPE_STRING) {
                        String v = c.getString(i);
                        if (v != null) {
                            o.put(cols[i], v);
                            haystack.append(v).append(' ');
                        }
                    }
                }
                if (q.isEmpty() || haystack.toString().toLowerCase().contains(q)) {
                    out.put(o);
                }
            }
        } catch (Throwable e) {
            try {
                JSONObject err = new JSONObject();
                err.put("error", String.valueOf(e.getMessage()));
                out.put(err);
            } catch (Exception ignored) {
            }
        } finally {
            if (c != null) {
                c.close();
            }
        }
        return out;
    }

    /** Resolve a real resource file (e.g. expression GIF) by provider id. */
    public static File fileFor(Context ctx, String type, String id) {
        if (id == null || id.isEmpty()) {
            return null;
        }
        Cursor c = null;
        try {
            Uri uri = Uri.parse(BASE + table(type));
            c = ctx.getContentResolver().query(uri, null, null, null, null);
            if (c == null) {
                return null;
            }
            int idCol = -1;
            for (String key : new String[]{"express_id", "expression_id", "action_id", "_id", "id"}) {
                int i = c.getColumnIndex(key);
                if (i >= 0) {
                    idCol = i;
                    break;
                }
            }
            int pathCol = c.getColumnIndex("file_path");
            if (idCol < 0 || pathCol < 0) {
                return null;
            }
            while (c.moveToNext()) {
                String value = c.getString(idCol);
                if (id.equals(value)) {
                    String path = c.getString(pathCol);
                    if (path == null || path.isEmpty()) {
                        return null;
                    }
                    File f = new File(path);
                    return f.exists() ? f : null;
                }
            }
        } catch (Throwable e) {
            return null;
        } finally {
            if (c != null) {
                c.close();
            }
        }
        return null;
    }

    public static String idOf(JSONObject o, String type) {
        String table = table(type);
        String[] keys = table.equals("behavior")
                ? new String[]{"behavior_id", "_id"}
                : table.equals("express")
                ? new String[]{"express_id", "expression_id", "id", "_id"}
                : new String[]{"action_id", "_id"};
        for (String k : keys) {
            String v = o.optString(k, "");
            if (!v.isEmpty()) {
                return v;
            }
        }
        return "";
    }
}
