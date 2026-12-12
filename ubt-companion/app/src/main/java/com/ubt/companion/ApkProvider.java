package com.ubt.companion;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;

import java.io.File;

/** Serves update/plugin APKs through a content:// URI for the installer. */
public final class ApkProvider extends ContentProvider {
    public static final String AUTHORITY = "com.ubt.companion.apk";

    @Override
    public boolean onCreate() {
        return true;
    }

    public static Uri uriFor(Context ctx, File file) {
        try {
            String root = ctx.getCacheDir().getCanonicalPath();
            String path = file.getCanonicalPath();
            if (path.startsWith(root + File.separator)) {
                return Uri.parse("content://" + AUTHORITY + "/cache/" + path.substring(root.length() + 1));
            }
            String files = ctx.getFilesDir().getCanonicalPath();
            if (path.startsWith(files + File.separator)) {
                return Uri.parse("content://" + AUTHORITY + "/files/" + path.substring(files.length() + 1));
            }
        } catch (Exception ignored) {
        }
        return Uri.parse("content://" + AUTHORITY + "/none");
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws java.io.FileNotFoundException {
        Context ctx = getContext();
        if (ctx == null) {
            throw new java.io.FileNotFoundException("no context");
        }
        String path = uri.getPath();
        if (path == null || path.startsWith("/none")) {
            throw new java.io.FileNotFoundException(String.valueOf(uri));
        }
        try {
            File root;
            String rel;
            if (path.startsWith("/cache/")) {
                root = ctx.getCacheDir();
                rel = path.substring("/cache/".length());
            } else if (path.startsWith("/files/")) {
                root = ctx.getFilesDir();
                rel = path.substring("/files/".length());
            } else {
                throw new java.io.FileNotFoundException("bad root");
            }
            File file = new File(root, rel).getCanonicalFile();
            if (!file.getPath().startsWith(root.getCanonicalPath() + File.separator) || !file.isFile()) {
                throw new java.io.FileNotFoundException("bad path");
            }
            return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
        } catch (java.io.FileNotFoundException e) {
            throw e;
        } catch (Exception e) {
            throw new java.io.FileNotFoundException(String.valueOf(e));
        }
    }

    @Override
    public String getType(Uri uri) {
        return "application/vnd.android.package-archive";
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
        return null;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] args) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] args) {
        return 0;
    }
}
