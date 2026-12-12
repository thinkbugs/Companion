package com.ubt.companion;

import android.content.Context;
import android.net.Uri;
import android.os.Bundle;

import java.util.ArrayList;

/** Talks to the robot's Sauron face database (com.ubtechinc.sauron.face provider). */
public final class FaceStore {
    private static final Uri URI = Uri.parse("content://com.ubtechinc.sauron.face");

    private FaceStore() {
    }

    public static final class Result {
        public final int code;
        public final String id;

        Result(int code, String id) {
            this.code = code;
            this.id = id == null ? "" : id;
        }

        public String describe() {
            switch (code) {
                case 0: return "成功";
                case 1: return "没有看清人脸";
                case 2: return "这张脸已经录过了";
                case 3: return "人脸库已满（最多 30 张）";
                case 4: return "注册失败或超时";
                case 5: return "正在录入其他人脸";
                case 8: return "电量过低，暂时不能录入";
                default: return "失败（" + code + "）";
            }
        }
    }

    public static Result register(Context ctx, String name) {
        Bundle extras = new Bundle();
        extras.putString("name", name);
        Bundle r = ctx.getContentResolver().call(URI, "method_insert", null, extras);
        return new Result(r == null ? -1 : r.getInt("resultCode", -1), r == null ? "" : r.getString("id"));
    }

    public static Result delete(Context ctx, String faceId) {
        Bundle extras = new Bundle();
        ArrayList<String> ids = new ArrayList<String>();
        ids.add(faceId);
        extras.putStringArrayList("ids", ids);
        Bundle r = ctx.getContentResolver().call(URI, "method_delete", null, extras);
        return new Result(r == null ? -1 : r.getInt("resultCode", -1), faceId);
    }

    public static Result rename(Context ctx, String faceId, String name) {
        Bundle extras = new Bundle();
        extras.putString("id", faceId);
        extras.putString("name", name);
        Bundle r = ctx.getContentResolver().call(URI, "method_update", null, extras);
        return new Result(r == null ? -1 : r.getInt("resultCode", -1), faceId);
    }

    public static int state(Context ctx) {
        Bundle r = ctx.getContentResolver().call(URI, "method_check_state", null, new Bundle());
        return r == null ? -1 : r.getInt("resultCode", -1);
    }
}
