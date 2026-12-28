import base64
import io
import os
import threading
import time

from fastapi import FastAPI
from pydantic import BaseModel

MODEL_PATH = os.getenv("YOLO_MODEL", "yolov8n.pt")
DEVICE = os.getenv("YOLO_DEVICE", "cpu")
DEFAULT_CONF = float(os.getenv("YOLO_CONF", "0.35"))

app = FastAPI(title="YunBanZhang Vision", version="0.1.0")
_model = None
_model_error = None
_load_lock = threading.Lock()


def get_model():
    global _model, _model_error
    if _model is not None:
        return _model
    if _model_error is not None:
        return None
    if not os.path.exists(MODEL_PATH):
        _model_error = f"model missing: {MODEL_PATH}; refusing network download"
        return None
    with _load_lock:
        if _model is not None:
            return _model
        if _model_error is not None:
            return None
        try:
            from ultralytics import YOLO
            _model = YOLO(MODEL_PATH)
        except Exception as e:  # noqa: BLE001
            _model_error = str(e)
            _model = None
    return _model


class DetectRequest(BaseModel):
    imageBase64: str | None = None
    imageUrl: str | None = None
    labels: list[str] | None = None
    conf: float | None = None


def load_image(req: DetectRequest):
    from PIL import Image
    if req.imageBase64:
        raw = req.imageBase64.split(",", 1)[-1]
        return Image.open(io.BytesIO(base64.b64decode(raw))).convert("RGB")
    if req.imageUrl:
        import requests
        r = requests.get(req.imageUrl, timeout=10)
        r.raise_for_status()
        return Image.open(io.BytesIO(r.content)).convert("RGB")
    raise ValueError("imageBase64 或 imageUrl 必填")


@app.on_event("startup")
def preload():
    threading.Thread(target=get_model, daemon=True).start()


@app.get("/health")
def health():
    # liveness 不加载/下载模型；模型由启动后台线程加载
    exists = os.path.exists(MODEL_PATH)
    ready = _model is not None
    status = "ready" if ready else ("error" if _model_error else "loading")
    names = []
    if ready and hasattr(_model, "names"):
        names = list(_model.names.values()) if isinstance(_model.names, dict) else _model.names
    return {
        "ok": exists and status != "error",
        "status": status,
        "ready": ready,
        "model": MODEL_PATH,
        "device": DEVICE,
        "modelReady": ready,
        "modelPresent": exists,
        "modelError": _model_error,
        "classes": names,
    }


@app.post("/detect")
def detect(req: DetectRequest):
    ts = int(time.time() * 1000)
    model = get_model()
    if model is None:
        return {"ok": False, "code": "vision_model_unavailable", "error": _model_error or "YOLO 模型不可用", "ts": ts, "detections": []}
    try:
        img = load_image(req)
        conf = max(0.05, min(0.95, req.conf or DEFAULT_CONF))
        names = model.names if hasattr(model, "names") else {}
        result = model.predict(img, conf=conf, device=DEVICE, verbose=False)[0]
        detections = []
        wanted = set(req.labels or [])
        for box in result.boxes:
            cls = int(box.cls[0].item())
            label = names.get(cls, str(cls)) if isinstance(names, dict) else names[cls]
            if wanted and label not in wanted:
                continue
            xyxy = [float(v) for v in box.xyxy[0].tolist()]
            c = [(xyxy[0] + xyxy[2]) / 2, (xyxy[1] + xyxy[3]) / 2]
            detections.append({
                "label": label,
                "conf": float(box.conf[0].item()),
                "bbox": xyxy,
                "center": c,
            })
        return {"ok": True, "ts": ts, "model": MODEL_PATH, "detections": detections}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "code": "vision_detect_failed", "error": str(e), "ts": ts, "detections": []}
