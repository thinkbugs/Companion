package com.ubt.companion;

import android.content.Context;
import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.graphics.YuvImage;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.Collections;

/** Continuous JPEG frames for a multipart MJPEG stream. */
public final class MjpegCamera {
    private static final String TAG = "UbMjpeg";
    public static final int W = 640;
    public static final int H = 480;

    private final Context ctx;
    private final HandlerThread thread;
    private final Handler handler;
    private volatile byte[] latest;
    private volatile long latestAt;
    private volatile int clients;
    private CameraDevice device;
    private CameraCaptureSession session;
    private ImageReader reader;
    private boolean starting;
    private long stopAt;

    public MjpegCamera(Context ctx) {
        this.ctx = ctx;
        thread = new HandlerThread("mjpeg");
        thread.start();
        handler = new Handler(thread.getLooper());
    }

    public synchronized void acquire() {
        clients++;
        stopAt = 0;
        if (latest == null && !starting && device == null) {
            startCamera();
        }
    }

    public synchronized void release() {
        clients = Math.max(0, clients - 1);
        if (clients == 0) {
            stopAt = System.currentTimeMillis() + 4000;
            handler.postDelayed(new Runnable() {
                @Override
                public void run() {
                    synchronized (MjpegCamera.this) {
                        if (clients == 0 && stopAt > 0 && System.currentTimeMillis() >= stopAt) {
                            stopCamera();
                        }
                    }
                }
            }, 4500);
        }
    }

    /** Drops all clients and frees the camera immediately (e.g. before WebRTC takes it). */
    public synchronized void forceStop() {
        clients = 0;
        stopAt = 0;
        handler.post(new Runnable() {
            @Override
            public void run() {
                closeCamera();
            }
        });
    }

    public synchronized boolean hasClients() {
        return clients > 0;
    }

    public byte[] latest(long maxAgeMs) {        byte[] b = latest;
        if (b == null || System.currentTimeMillis() - latestAt > maxAgeMs) {
            return null;
        }
        return b;
    }

    public long latestAt() {
        return latestAt;
    }

    public boolean hasFrame() {
        return latest != null;
    }

    private void startCamera() {
        starting = true;
        handler.post(new Runnable() {
            @Override
            public void run() {
                try {
                    openCamera();
                } catch (Throwable e) {
                    Log.w(TAG, "start: " + e);
                    starting = false;
                }
            }
        });
    }

    private void openCamera() throws Exception {
        CameraManager cm = (CameraManager) ctx.getSystemService(Context.CAMERA_SERVICE);
        if (cm == null) {
            starting = false;
            return;
        }
        String id = null;
        for (String name : cm.getCameraIdList()) {
            CameraCharacteristics ch = cm.getCameraCharacteristics(name);
            Integer facing = ch.get(CameraCharacteristics.LENS_FACING);
            if (facing != null && facing == CameraCharacteristics.LENS_FACING_FRONT) {
                id = name;
                break;
            }
            if (id == null) {
                id = name;
            }
        }
        if (id == null) {
            starting = false;
            return;
        }
        reader = ImageReader.newInstance(W, H, ImageFormat.YUV_420_888, 3);
        reader.setOnImageAvailableListener(new ImageReader.OnImageAvailableListener() {
            @Override
            public void onImageAvailable(ImageReader r) {
                Image img = null;
                try {
                    img = r.acquireNextImage();
                    if (img != null) {
                        byte[] jpeg = yuvToJpeg(img);
                        if (jpeg != null) {
                            latest = jpeg;
                            latestAt = System.currentTimeMillis();
                        }
                    }
                } catch (Throwable e) {
                    Log.w(TAG, "frame: " + e.getMessage());
                } finally {
                    if (img != null) {
                        img.close();
                    }
                }
            }
        }, handler);
        cm.openCamera(id, new CameraDevice.StateCallback() {
            @Override
            public void onOpened(CameraDevice d) {
                device = d;
                try {
                    d.createCaptureSession(Collections.singletonList(reader.getSurface()),
                            new CameraCaptureSession.StateCallback() {
                                @Override
                                public void onConfigured(CameraCaptureSession s) {
                                    session = s;
                                    try {
                                        CaptureRequest.Builder b = d.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                                        b.addTarget(reader.getSurface());
                                        b.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
                                        s.setRepeatingRequest(b.build(), null, handler);
                                        starting = false;
                                        Log.i(TAG, "mjpeg camera started");
                                    } catch (Throwable e) {
                                        Log.w(TAG, "repeat: " + e);
                                        starting = false;
                                    }
                                }

                                @Override
                                public void onConfigureFailed(CameraCaptureSession s) {
                                    Log.w(TAG, "session failed");
                                    starting = false;
                                }
                            }, handler);
                } catch (Throwable e) {
                    Log.w(TAG, "session: " + e);
                    starting = false;
                }
            }

            @Override
            public void onDisconnected(CameraDevice d) {
                starting = false;
                closeCamera();
            }

            @Override
            public void onError(CameraDevice d, int error) {
                Log.w(TAG, "camera error " + error);
                starting = false;
                closeCamera();
            }
        }, handler);
    }

    private static byte[] yuvToJpeg(Image image) {
        int w = image.getWidth();
        int h = image.getHeight();
        Image.Plane[] planes = image.getPlanes();
        ByteBuffer yBuf = planes[0].getBuffer();
        ByteBuffer uBuf = planes[1].getBuffer();
        ByteBuffer vBuf = planes[2].getBuffer();
        int yRow = planes[0].getRowStride();
        int uvRow = planes[1].getRowStride();
        int uvPixel = planes[1].getPixelStride();
        byte[] nv21 = new byte[w * h * 3 / 2];
        int pos = 0;
        for (int row = 0; row < h; row++) {
            int off = row * yRow;
            for (int col = 0; col < w; col++) {
                nv21[pos++] = yBuf.get(off + col);
            }
        }
        int uvHeight = h / 2;
        int uvWidth = w / 2;
        for (int row = 0; row < uvHeight; row++) {
            int off = row * uvRow;
            for (int col = 0; col < uvWidth; col++) {
                int idx = off + col * uvPixel;
                nv21[pos++] = vBuf.get(idx);
                nv21[pos++] = uBuf.get(idx);
            }
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        YuvImage yuv = new YuvImage(nv21, ImageFormat.NV21, w, h, null);
        yuv.compressToJpeg(new Rect(0, 0, w, h), 62, out);
        return out.toByteArray();
    }

    private void stopCamera() {
        handler.post(new Runnable() {
            @Override
            public void run() {
                closeCamera();
            }
        });
    }

    private void closeCamera() {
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
            if (reader != null) {
                reader.close();
            }
        } catch (Throwable ignored) {
        }
        session = null;
        device = null;
        reader = null;
        latest = null;
        starting = false;
    }
}
