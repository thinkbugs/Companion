package com.ubt.companion;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.PointF;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.FaceDetector;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.util.Size;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.Collections;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/** Camera2 still capture + local face counting. */
public final class VisionService {
    private static final String TAG = "UbVision";

    public static final class Result {
        public String path = "";
        public int faces = -1;
        public String error = "";
    }

    private final Context ctx;
    private final ExecutorService exec = Executors.newSingleThreadExecutor();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Semaphore cameraLock = new Semaphore(1);
    public VisionService(Context ctx) {
        this.ctx = ctx;
    }

    public Result captureSync(long timeoutMs) {
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<Result> ref = new AtomicReference<Result>();
        capture(new Camera2Callback() {
            @Override
            public void onDone(Result result) {
                ref.set(result);
                latch.countDown();
            }
        });
        try {
            latch.await(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
        }
        Result r = ref.get();
        if (r == null) {
            r = new Result();
            r.error = "timeout";
        }
        return r;
    }

    public interface Camera2Callback {
        void onDone(Result result);
    }

    public void capture(final Camera2Callback cb) {
        if (ctx.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            Result r = new Result();
            r.error = "no camera permission";
            cb.onDone(r);
            return;
        }
        exec.execute(new Runnable() {
            @Override
            public void run() {
                boolean acquired = false;
                try {
                    acquired = cameraLock.tryAcquire(15, TimeUnit.SECONDS);
                    if (!acquired) {
                        Result r = new Result();
                        r.error = "busy";
                        cb.onDone(r);
                        return;
                    }
                    captureInternal(new Camera2Callback() {
                        @Override
                        public void onDone(Result result) {
                            try {
                                cb.onDone(result);
                            } finally {
                                cameraLock.release();
                            }
                        }
                    });
                    acquired = false;
                } catch (Throwable e) {
                    Log.w(TAG, "capture: " + e);
                    Result r = new Result();
                    r.error = String.valueOf(e.getMessage());
                    cb.onDone(r);
                } finally {
                    if (acquired) {
                        cameraLock.release();
                    }
                }
            }
        });
    }

    private void captureInternal(final Camera2Callback cb) throws Exception {
        final CameraManager cm = (CameraManager) ctx.getSystemService(Context.CAMERA_SERVICE);
        if (cm == null) {
            throw new IllegalStateException("no camera manager");
        }
        String cameraId = null;
        for (String id : cm.getCameraIdList()) {
            CameraCharacteristics ch = cm.getCameraCharacteristics(id);
            Integer facing = ch.get(CameraCharacteristics.LENS_FACING);
            if (facing != null && facing == CameraCharacteristics.LENS_FACING_FRONT) {
                cameraId = id;
                break;
            }
            if (cameraId == null) {
                cameraId = id;
            }
        }
        if (cameraId == null) {
            throw new IllegalStateException("no camera");
        }
        CameraCharacteristics ch = cm.getCameraCharacteristics(cameraId);
        StreamConfigurationMap map = ch.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
        Size size = new Size(640, 480);
        if (map != null) {
            Size[] sizes = map.getOutputSizes(android.graphics.ImageFormat.JPEG);
            if (sizes != null && sizes.length > 0) {
                size = pickSize(sizes, 640, 480);
            }
        }
        final ImageReader reader = ImageReader.newInstance(size.getWidth(), size.getHeight(),
                android.graphics.ImageFormat.JPEG, 2);
        final AtomicBoolean done = new AtomicBoolean(false);
        final AtomicReference<CameraDevice> deviceRef = new AtomicReference<CameraDevice>();
        final AtomicReference<CameraCaptureSession> sessionRef = new AtomicReference<CameraCaptureSession>();
        final Runnable[] timeout = new Runnable[1];

        reader.setOnImageAvailableListener(new ImageReader.OnImageAvailableListener() {
            @Override
            public void onImageAvailable(ImageReader r) {
                if (!done.compareAndSet(false, true)) {
                    return;
                }
                Image img = null;
                Result result = new Result();
                try {
                    img = r.acquireNextImage();
                    ByteBuffer buf = img.getPlanes()[0].getBuffer();
                    byte[] data = new byte[buf.remaining()];
                    buf.get(data);
                    File dir = new File(ctx.getFilesDir(), "photos");
                    if (!dir.exists()) {
                        dir.mkdirs();
                    }
                    File out = new File(dir, "photo_" + System.currentTimeMillis() + ".jpg");
                    FileOutputStream fos = new FileOutputStream(out);
                    fos.write(data);
                    fos.close();
                    result.path = out.getAbsolutePath();
                    result.faces = countFaces(data);
                    Log.i(TAG, "photo " + data.length + "B faces=" + result.faces);
                } catch (Throwable e) {
                    result.error = String.valueOf(e.getMessage());
                } finally {
                    if (img != null) {
                        img.close();
                    }
                    cleanup(reader, sessionRef.get(), deviceRef.get());
                    handler.removeCallbacks(timeout[0]);
                }
                cb.onDone(result);
            }
        }, handler);

        timeout[0] = new Runnable() {
            @Override
            public void run() {
                if (done.compareAndSet(false, true)) {
                    Result result = new Result();
                    result.error = "timeout";
                    cleanup(reader, sessionRef.get(), deviceRef.get());
                    cb.onDone(result);
                }
            }
        };
        handler.postDelayed(timeout[0], 12000);

        cm.openCamera(cameraId, new CameraDevice.StateCallback() {
            @Override
            public void onOpened(CameraDevice device) {
                deviceRef.set(device);
                try {
                    device.createCaptureSession(Collections.singletonList(reader.getSurface()),
                            new CameraCaptureSession.StateCallback() {
                                @Override
                                public void onConfigured(CameraCaptureSession session) {
                                    sessionRef.set(session);
                                    try {
                                        CaptureRequest.Builder b = device.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE);
                                        b.addTarget(reader.getSurface());
                                        b.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
                                        session.capture(b.build(), null, handler);
                                    } catch (Throwable e) {
                                        if (done.compareAndSet(false, true)) {
                                            Result r = new Result();
                                            r.error = String.valueOf(e.getMessage());
                                            cleanup(reader, session, device);
                                            cb.onDone(r);
                                        }
                                    }
                                }

                                @Override
                                public void onConfigureFailed(CameraCaptureSession session) {
                                    if (done.compareAndSet(false, true)) {
                                        Result r = new Result();
                                        r.error = "session failed";
                                        cleanup(reader, session, device);
                                        cb.onDone(r);
                                    }
                                }
                            }, handler);
                } catch (Throwable e) {
                    if (done.compareAndSet(false, true)) {
                        Result r = new Result();
                        r.error = String.valueOf(e.getMessage());
                        cleanup(reader, null, device);
                        cb.onDone(r);
                    }
                }
            }

            @Override
            public void onDisconnected(CameraDevice device) {
                if (done.compareAndSet(false, true)) {
                    Result r = new Result();
                    r.error = "camera disconnected";
                    cleanup(reader, null, device);
                    cb.onDone(r);
                }
            }

            @Override
            public void onError(CameraDevice device, int error) {
                if (done.compareAndSet(false, true)) {
                    Result r = new Result();
                    r.error = "camera error " + error;
                    cleanup(reader, null, device);
                    cb.onDone(r);
                }
            }
        }, handler);
    }

    private static Size pickSize(Size[] sizes, int wantW, int wantH) {
        Size best = sizes[0];
        long bestDiff = Long.MAX_VALUE;
        for (Size s : sizes) {
            long diff = Math.abs((long) s.getWidth() - wantW) + Math.abs((long) s.getHeight() - wantH);
            if (diff < bestDiff) {
                bestDiff = diff;
                best = s;
            }
        }
        return best;
    }

    private static void cleanup(ImageReader reader, CameraCaptureSession session, CameraDevice device) {
        try {
            if (session != null) {
                session.close();
            }
        } catch (Throwable ignored) {
        }
        try {
            if (device != null) {
                device.close();
            }
        } catch (Throwable ignored) {
        }
        try {
            reader.close();
        } catch (Throwable ignored) {
        }
    }

    public static int countFaces(byte[] jpeg) {
        try {
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, opts);
            int sample = 1;
            while (opts.outWidth / (sample * 2) >= 480) {
                sample *= 2;
            }
            opts.inJustDecodeBounds = false;
            opts.inSampleSize = sample;
            Bitmap src = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, opts);
            if (src == null) {
                return 0;
            }
            Bitmap bmp = src.getConfig() == Bitmap.Config.RGB_565 ? src : src.copy(Bitmap.Config.RGB_565, false);
            int w = bmp.getWidth() & ~1;
            int h = bmp.getHeight();
            Bitmap even = bmp;
            if (w != bmp.getWidth()) {
                even = Bitmap.createBitmap(bmp, 0, 0, w, h);
            }
            FaceDetector detector = new FaceDetector(w, h, 5);
            FaceDetector.Face[] faces = new FaceDetector.Face[5];
            int n = detector.findFaces(even, faces);
            if (even != bmp) {
                even.recycle();
            }
            if (bmp != src) {
                bmp.recycle();
            }
            src.recycle();
            return Math.max(0, n);
        } catch (Throwable e) {
            Log.w(TAG, "faces: " + e.getMessage());
            return 0;
        }
    }
}
