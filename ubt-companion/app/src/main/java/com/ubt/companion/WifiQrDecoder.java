package com.ubt.companion;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.Log;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.MultiFormatReader;
import com.google.zxing.NotFoundException;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.Result;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.InvertedLuminanceSource;

import java.util.ArrayList;
import java.util.EnumMap;
import java.util.Map;

/** Offline ZXing QR decoder for JPEG camera frames; never logs decoded contents (may contain passwords). */
public final class WifiQrDecoder {
    private static final String TAG = "UbWifiQrDecode";
    private static volatile long lastErrorLogAt;

    private WifiQrDecoder() {
    }

    public static String decodeJpeg(byte[] jpeg) {
        if (jpeg == null || jpeg.length == 0) {
            return null;
        }
        Bitmap bmp = null;
        try {
            bmp = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length);
            if (bmp == null) {
                return null;
            }
            int w = bmp.getWidth();
            int h = bmp.getHeight();
            if (w <= 0 || h <= 0) {
                return null;
            }
            int[] pixels = new int[w * h];
            bmp.getPixels(pixels, 0, w, 0, 0, w, h);
            RGBLuminanceSource source = new RGBLuminanceSource(w, h, pixels);
            String text = tryDecode(source);
            if (text == null) {
                text = tryDecode(new InvertedLuminanceSource(source));
            }
            return text;
        } catch (Throwable t) {
            long now = System.currentTimeMillis();
            if (now - lastErrorLogAt > 10000L) {
                lastErrorLogAt = now;
                Log.w(TAG, "qr decode error: " + t.getClass().getSimpleName());
            }
            return null;
        } finally {
            try {
                if (bmp != null) {
                    bmp.recycle();
                }
            } catch (Throwable ignored) {
            }
        }
    }

    private static String tryDecode(com.google.zxing.LuminanceSource source) {
        MultiFormatReader reader = new MultiFormatReader();
        try {
            Map<DecodeHintType, Object> hints = new EnumMap<DecodeHintType, Object>(DecodeHintType.class);
            hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
            hints.put(DecodeHintType.CHARACTER_SET, "UTF-8");
            ArrayList<BarcodeFormat> formats = new ArrayList<BarcodeFormat>();
            formats.add(BarcodeFormat.QR_CODE);
            hints.put(DecodeHintType.POSSIBLE_FORMATS, formats);
            reader.setHints(hints);
            Result r = reader.decodeWithState(new BinaryBitmap(new HybridBinarizer(source)));
            return r == null ? null : r.getText();
        } catch (NotFoundException e) {
            return null;
        } catch (Throwable t) {
            long now = System.currentTimeMillis();
            if (now - lastErrorLogAt > 10000L) {
                lastErrorLogAt = now;
                Log.w(TAG, "qr try decode error: " + t.getClass().getSimpleName());
            }
            return null;
        } finally {
            try {
                reader.reset();
            } catch (Throwable ignored) {
            }
        }
    }
}
