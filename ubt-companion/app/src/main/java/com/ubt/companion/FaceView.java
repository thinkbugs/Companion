package com.ubt.companion;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.util.AttributeSet;
import android.view.View;

/** Minimal vector face: no emoji font dependency. */
public class FaceView extends View {
    public static final int IDLE = 0;
    public static final int LISTENING = 1;
    public static final int SPEAKING = 2;
    public static final int INTERRUPTED = 3;

    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private int state = IDLE;

    public FaceView(Context context) {
        super(context);
        init();
    }

    public FaceView(Context context, AttributeSet attrs) {
        super(context, attrs);
        init();
    }

    private void init() {
        paint.setColor(0xFFFFFFFF);
        paint.setStyle(Paint.Style.STROKE);
    }

    public void setState(int value) {
        if (state != value) {
            state = value;
            invalidate();
        }
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        int w = getWidth();
        int h = getHeight();
        float cx = w / 2f;
        float cy = h / 2f;
        float r = Math.min(w, h) * 0.30f;
        paint.setStrokeWidth(Math.max(4f, r * 0.035f));

        canvas.drawCircle(cx, cy, r, paint);

        float eyeY = cy - r * 0.28f;
        float eyeDx = r * 0.36f;
        float eyeR = r * 0.085f;
        paint.setStyle(Paint.Style.FILL);
        if (state == INTERRUPTED) {
            canvas.drawCircle(cx - eyeDx, eyeY, eyeR * 1.35f, paint);
            canvas.drawCircle(cx + eyeDx, eyeY, eyeR * 1.35f, paint);
        } else if (state == SPEAKING) {
            canvas.drawCircle(cx - eyeDx, eyeY + eyeR * 0.4f, eyeR, paint);
            canvas.drawCircle(cx + eyeDx, eyeY + eyeR * 0.4f, eyeR, paint);
        } else {
            canvas.drawCircle(cx - eyeDx, eyeY, eyeR, paint);
            canvas.drawCircle(cx + eyeDx, eyeY, eyeR, paint);
        }

        paint.setStyle(Paint.Style.STROKE);
        float mouthY = cy + r * 0.34f;
        if (state == LISTENING) {
            canvas.drawLine(cx - r * 0.22f, mouthY, cx + r * 0.22f, mouthY, paint);
        } else if (state == SPEAKING) {
            RectF oval = new RectF(cx - r * 0.20f, mouthY - r * 0.10f, cx + r * 0.20f, mouthY + r * 0.14f);
            paint.setStyle(Paint.Style.FILL);
            canvas.drawOval(oval, paint);
            paint.setStyle(Paint.Style.STROKE);
        } else if (state == INTERRUPTED) {
            paint.setStyle(Paint.Style.FILL);
            canvas.drawCircle(cx, mouthY, r * 0.11f, paint);
            paint.setStyle(Paint.Style.STROKE);
        } else {
            RectF arc = new RectF(cx - r * 0.30f, mouthY - r * 0.20f, cx + r * 0.30f, mouthY + r * 0.18f);
            canvas.drawArc(arc, 20, 140, false, paint);
        }
    }
}
