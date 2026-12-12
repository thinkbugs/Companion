package com.ubt.companion;

import android.content.Context;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Log;

import org.webrtc.Camera2Enumerator;
import org.webrtc.CameraEnumerator;
import org.webrtc.DataChannel;
import org.webrtc.DefaultVideoDecoderFactory;
import org.webrtc.DefaultVideoEncoderFactory;
import org.webrtc.EglBase;
import org.webrtc.IceCandidate;
import org.webrtc.MediaConstraints;
import org.webrtc.MediaStream;
import org.webrtc.MediaStreamTrack;
import org.webrtc.PeerConnection;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.RtpReceiver;
import org.webrtc.RtpTransceiver;
import org.webrtc.SdpObserver;
import org.webrtc.SessionDescription;
import org.webrtc.SurfaceTextureHelper;
import org.webrtc.VideoCapturer;
import org.webrtc.VideoSource;
import org.webrtc.VideoTrack;

import java.util.ArrayList;
import java.util.Collections;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** Receive-only WebRTC video from the device camera to a LAN browser. */
public final class WebRtcServer {
    private static final String TAG = "UbRtc";

    private final Context ctx;
    private final HandlerThread thread;
    private final Handler handler;
    private PeerConnectionFactory factory;
    private EglBase egl;
    private SurfaceTextureHelper helper;
    private VideoCapturer capturer;
    private VideoSource source;
    private VideoTrack track;
    private PeerConnection peer;
    private volatile String lastError = "";
    private volatile boolean capturing;

    public boolean isCapturing() {
        return capturing;
    }

    public WebRtcServer(Context ctx) {
        this.ctx = ctx;
        thread = new HandlerThread("webrtc");
        thread.start();
        handler = new Handler(thread.getLooper());
        handler.post(new Runnable() {
            @Override
            public void run() {
                init();
            }
        });
    }

    private void init() {
        try {
            PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions
                    .builder(ctx)
                    .setEnableInternalTracer(false)
                    .createInitializationOptions());
            egl = EglBase.create();
            factory = PeerConnectionFactory.builder()
                    .setOptions(new PeerConnectionFactory.Options())
                    .setVideoEncoderFactory(new DefaultVideoEncoderFactory(egl.getEglBaseContext(), true, true))
                    .setVideoDecoderFactory(new DefaultVideoDecoderFactory(egl.getEglBaseContext()))
                    .createPeerConnectionFactory();
            helper = SurfaceTextureHelper.create("CaptureThread", egl.getEglBaseContext());
            capturer = createCapturer(new Camera2Enumerator(ctx));
            if (capturer == null) {
                lastError = "no camera capturer";
                Log.w(TAG, lastError);
                return;
            }
            source = factory.createVideoSource(false);
            capturer.initialize(helper, ctx, source.getCapturerObserver());
            track = factory.createVideoTrack("video0", source);
            Log.i(TAG, "webrtc ready capturer=" + capturer.getClass().getSimpleName());
        } catch (Throwable e) {
            lastError = String.valueOf(e);
            Log.e(TAG, "init failed: " + e, e);
        }
    }

    private static VideoCapturer createCapturer(CameraEnumerator enumerator) {
        for (String name : enumerator.getDeviceNames()) {
            if (enumerator.isFrontFacing(name)) {
                VideoCapturer c = enumerator.createCapturer(name, null);
                if (c != null) {
                    return c;
                }
            }
        }
        for (String name : enumerator.getDeviceNames()) {
            VideoCapturer c = enumerator.createCapturer(name, null);
            if (c != null) {
                return c;
            }
        }
        return null;
    }

    public String offer(final String sdp, long timeoutMs) {
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<String> answer = new AtomicReference<String>();
        handler.post(new Runnable() {
            @Override
            public void run() {
                try {
                    if (factory == null || track == null) {
                        answer.set("error: " + (lastError.isEmpty() ? "not ready" : lastError));
                        return;
                    }
                    if (!capturing && capturer != null) {
                        capturer.startCapture(640, 480, 15);
                        capturing = true;
                    }
                    if (peer != null) {
                        peer.close();
                        peer = null;
                    }
                    PeerConnection.RTCConfiguration config =
                            new PeerConnection.RTCConfiguration(new ArrayList<PeerConnection.IceServer>());
                    config.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
                    peer = factory.createPeerConnection(config, new PeerConnection.Observer() {
                        @Override public void onSignalingChange(PeerConnection.SignalingState state) { }
                        @Override public void onIceConnectionChange(PeerConnection.IceConnectionState state) { Log.i(TAG, "ice " + state); }
                        @Override public void onIceConnectionReceivingChange(boolean receiving) { }
                        @Override public void onIceGatheringChange(PeerConnection.IceGatheringState state) { Log.i(TAG, "gather " + state); }
                        @Override public void onIceCandidate(IceCandidate candidate) { }
                        @Override public void onIceCandidatesRemoved(IceCandidate[] candidates) { }
                        @Override public void onAddStream(MediaStream stream) { }
                        @Override public void onRemoveStream(MediaStream stream) { }
                        @Override public void onDataChannel(DataChannel channel) { }
                        @Override public void onRenegotiationNeeded() { }
                        @Override public void onAddTrack(RtpReceiver receiver, MediaStream[] streams) { }
                        @Override public void onTrack(RtpTransceiver transceiver) { }
                    });
                    if (peer == null) {
                        answer.set("error: peer null");
                        return;
                    }
                    peer.addTrack(track, Collections.singletonList("stream0"));
                    peer.setRemoteDescription(new SimpleObserver() {
                        @Override
                        public void onSetSuccess() {
                            peer.createAnswer(new SimpleObserver() {
                                @Override
                                public void onCreateSuccess(SessionDescription desc) {
                                    peer.setLocalDescription(new SimpleObserver() {
                                        @Override
                                        public void onSetSuccess() {
                                            handler.postDelayed(new Runnable() {
                                                @Override
                                                public void run() {
                                                    SessionDescription local = peer.getLocalDescription();
                                                    answer.set(local == null ? "error: no local sdp" : local.description);
                                                    latch.countDown();
                                                }
                                            }, 1500);
                                        }
                                    }, desc);
                                }
                            }, new MediaConstraints());
                        }
                    }, new SessionDescription(SessionDescription.Type.OFFER, sdp));
                } catch (Throwable e) {
                    answer.set("error: " + e.getMessage());
                    latch.countDown();
                }
            }
        });
        try {
            latch.await(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
        }
        String result = answer.get();
        return result == null ? "error: timeout" : result;
    }

    public void stop() {
        handler.post(new Runnable() {
            @Override
            public void run() {
                try {
                    if (peer != null) {
                        peer.close();
                        peer = null;
                    }
                    if (capturer != null && capturing) {
                        capturer.stopCapture();
                        capturing = false;
                    }
                } catch (Throwable ignored) {
                }
            }
        });
    }

    private static class SimpleObserver implements SdpObserver {
        @Override public void onCreateSuccess(SessionDescription sdp) { }
        @Override public void onSetSuccess() { }
        @Override public void onCreateFailure(String error) { Log.w(TAG, "sdp create: " + error); }
        @Override public void onSetFailure(String error) { Log.w(TAG, "sdp set: " + error); }
    }
}
