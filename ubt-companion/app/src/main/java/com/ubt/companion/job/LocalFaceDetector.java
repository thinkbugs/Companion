package com.ubt.companion.job;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.PointF;
import android.graphics.Rect;
import android.media.FaceDetector;
import android.util.Log;

import java.util.ArrayList;
import java.util.List;

/** On-device face detection using the platform android.media.FaceDetector (no new deps). */
public final class LocalFaceDetector {
    private static final String TAG = "UbLocalFace";

    public static final class Result {
        public boolean available;
        public int faces = -1;
        public String error = "";
        public float confidence = -1f;
        public Rect firstBbox;
        public final List<Rect> bboxes = new ArrayList<Rect>();
    }

    private LocalFaceDetector() {
    }

    public static Result detect(byte[] jpeg, int maxFaces) {
        Result r = new Result();
        if (jpeg == null || jpeg.length == 0) {
            r.error = "no_frame";
            return r;
        }
        Bitmap src = null;
        Bitmap bmp = null;
        try {
            src = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length);
            if (src == null) {
                r.error = "decode_failed";
                return r;
            }
            if (src.getConfig() != Bitmap.Config.RGB_565) {
                bmp = src.copy(Bitmap.Config.RGB_565, false);
            } else {
                bmp = src;
            }
            if (bmp == null) {
                r.error = "convert_failed";
                return r;
            }
            int ow = src.getWidth();
            int oh = src.getHeight();
            float scale = 1f;
            Bitmap work = bmp;
            Bitmap small = null;
            if (ow > 320) {
                int tw = 320;
                int th = Math.max(2, Math.round(oh * (tw / (float) ow)));
                Bitmap scaled = Bitmap.createScaledBitmap(src, tw, th, true);
                if (scaled != null) {
                    Bitmap s565 = scaled.copy(Bitmap.Config.RGB_565, false);
                    try {
                        scaled.recycle();
                    } catch (Throwable ignored) {
                    }
                    if (s565 != null) {
                        small = s565;
                        work = small;
                        scale = ow / (float) tw;
                    }
                }
            }
            int w = work.getWidth();
            int h = work.getHeight();
            int n = Math.max(1, Math.min(8, maxFaces));
            FaceDetector fd = new FaceDetector(w, h, n);
            FaceDetector.Face[] out = new FaceDetector.Face[n];
            int found = fd.findFaces(work, out);
            r.available = true;
            r.faces = Math.max(0, found);
            for (int i = 0; i < found && i < out.length; i++) {
                FaceDetector.Face f = out[i];
                if (f == null) {
                    continue;
                }
                PointF mid = new PointF();
                f.getMidPoint(mid);
                float eyes = f.eyesDistance();
                float conf = f.confidence();
                if (conf > r.confidence) {
                    r.confidence = conf;
                }
                int size = Math.max(8, Math.round(eyes * 2f * scale));
                int cx = Math.round(mid.x * scale);
                int cy = Math.round(mid.y * scale);
                Rect rect = new Rect(cx - size / 2, cy - size / 2, cx + size / 2, cy + size / 2);
                r.bboxes.add(rect);
                if (r.firstBbox == null) {
                    r.firstBbox = rect;
                }
            }
            try {
                if (small != null) {
                    small.recycle();
                }
            } catch (Throwable ignored) {
            }
            return r;
        } catch (Throwable e) {
            Log.w(TAG, "detect failed: " + e.getMessage());
            Result fail = new Result();
            fail.available = false;
            fail.faces = -1;
            fail.error = "detector_error: " + e.getMessage();
            return fail;
        } finally {
            try {
                if (bmp != null && bmp != src) {
                    bmp.recycle();
                }
                if (src != null) {
                    src.recycle();
                }
            } catch (Throwable ignored) {
            }
        }
    }
}
