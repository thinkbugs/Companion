package com.ubt.companion.job;

/** Pure decision helpers for A3 local vision (FaceDetector primary, SDK face count auxiliary). */
public final class LocalVisionPolicy {
    public static final String MODEL = "android.media.FaceDetector";

    private LocalVisionPolicy() {
    }

    /** null = unmeasurable; otherwise strictly faces > 0. */
    public static Boolean personPresent(Integer faces) {
        if (faces == null || faces < 0) {
            return null;
        }
        return faces > 0;
    }

    /** Local detector wins when it actually ran; SDK count is used only as auxiliary fallback. */
    public static Integer chooseFaces(boolean localAvailable, int localFaces, int sdkFaces) {
        if (localAvailable && localFaces >= 0) {
            return localFaces;
        }
        if (sdkFaces >= 0) {
            return sdkFaces;
        }
        return null;
    }

    public static String chooseSource(boolean localAvailable, int sdkFaces) {
        if (localAvailable) {
            return "local_face_detector";
        }
        if (sdkFaces >= 0) {
            return "sdk_face_count_aux";
        }
        return "none";
    }
}
