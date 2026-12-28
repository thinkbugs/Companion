import base64
import io
import json
import os
import threading
import time

from fastapi import FastAPI
from pydantic import BaseModel

MODEL_PATH = os.getenv("YOLO_ONNX_MODEL", os.getenv("YOLO_MODEL", "yolov8n.onnx"))
DEVICE = "cpu"
DEFAULT_CONF = float(os.getenv("YOLO_CONF", "0.35"))
INPUT_SIZE = int(os.getenv("YOLO_INPUT_SIZE", "640"))
NMS_IOU = float(os.getenv("YOLO_NMS_IOU", "0.7"))
MAX_DET = int(os.getenv("YOLO_MAX_DET", "300"))
THREADS = int(os.getenv("ORT_INTRA_THREADS", "2"))
os.environ.setdefault("OPENBLAS_NUM_THREADS", str(THREADS))
os.environ.setdefault("OMP_NUM_THREADS", str(THREADS))

COCO_NAMES = [
    "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck", "boat", "traffic light",
    "fire hydrant", "stop sign", "parking meter", "bench", "bird", "cat", "dog", "horse", "sheep", "cow",
    "elephant", "bear", "zebra", "giraffe", "backpack", "umbrella", "handbag", "tie", "suitcase", "frisbee",
    "skis", "snowboard", "sports ball", "kite", "baseball bat", "baseball glove", "skateboard", "surfboard",
    "tennis racket", "bottle", "wine glass", "cup", "fork", "knife", "spoon", "bowl", "banana", "apple",
    "sandwich", "orange", "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair", "couch",
    "potted plant", "bed", "dining table", "toilet", "tv", "laptop", "mouse", "remote", "keyboard",
    "cell phone", "microwave", "oven", "toaster", "sink", "refrigerator", "book", "clock", "vase",
    "scissors", "teddy bear", "hair drier", "toothbrush",
]

CLASSES_ENV = os.getenv("YOLO_CLASSES_FILE") or os.getenv("YOLO_CLASSES_JSON") or ""
HERE = os.path.dirname(os.path.abspath(__file__))
AUX_MODEL_ENV = os.getenv("YOLO_ONNX_MODEL_AUX", "").strip()
AUX_CLASSES_ENV = (os.getenv("YOLO_ONNX_CLASSES_AUX") or os.getenv("YOLO_CLASSES_AUX_FILE") or "").strip()
AUX_DEFAULT_MODEL = os.path.join(HERE, "models", "phone_stand_yolov8n.onnx")
AUX_DEFAULT_CLASSES = os.path.join(HERE, "models", "phone_stand_classes.json")


def normalize_class_data(data, source=""):
    if isinstance(data, dict):
        if "classes" in data:
            data = data.get("classes")
        elif "names" in data:
            data = data.get("names")
    if isinstance(data, dict):
        try:
            data = [data[k] for k in sorted(data, key=lambda x: int(x))]
        except Exception:  # noqa: BLE001
            raise ValueError("classes JSON mapping keys must be integer strings")
    if not isinstance(data, list) or not data:
        raise ValueError("classes JSON must be a non-empty array of strings")
    names = []
    seen = set()
    for item in data:
        if not isinstance(item, str) or not item.strip():
            raise ValueError("classes JSON items must be non-empty strings")
        name = item.strip()
        if name in seen:
            raise ValueError(f"duplicate class name: {name}")
        seen.add(name)
        names.append(name)
    return names


def load_class_names():
    raw = CLASSES_ENV.strip()
    if not raw:
        return list(COCO_NAMES), "builtin-coco"
    if raw.startswith("[") or raw.startswith("{"):
        try:
            data = json.loads(raw)
        except Exception as e:  # noqa: BLE001
            raise ValueError(f"invalid classes JSON: {e}")
        source = "inline"
    else:
        path = os.path.abspath(raw)
        if not os.path.exists(path):
            raise ValueError(f"classes file missing: {path}")
        try:
            with open(path, "r", encoding="utf-8") as fh:
                data = json.load(fh)
        except Exception as e:  # noqa: BLE001
            raise ValueError(f"classes JSON load failed: {e}")
        source = f"file:{path}"
    return normalize_class_data(data), source


try:
    CLASS_NAMES, CLASSES_SOURCE = load_class_names()
    CLASSES_ERROR = None
except Exception as exc:  # noqa: BLE001
    CLASS_NAMES = []
    CLASSES_SOURCE = CLASSES_ENV
    CLASSES_ERROR = f"classes config error: {exc}"


def load_aux_config():
    if os.getenv("YOLO_ONNX_MODEL_AUX_DISABLE", "0") == "1":
        return "", [], "", False
    raw = AUX_MODEL_ENV
    if raw:
        model_path = os.path.abspath(raw)
    else:
        if os.getenv("YOLO_AUX_AUTO", "1") == "0":
            return "", [], "", False
        model_path = AUX_DEFAULT_MODEL if os.path.exists(AUX_DEFAULT_MODEL) else ""
    if not model_path:
        return "", [], "", False
    raw_classes = AUX_CLASSES_ENV
    if raw_classes:
        if raw_classes.startswith("[") or raw_classes.startswith("{"):
            try:
                data = json.loads(raw_classes)
            except Exception as e:  # noqa: BLE001
                raise ValueError(f"invalid aux classes JSON: {e}")
            source = "aux-inline"
        else:
            cp = os.path.abspath(raw_classes)
            if not os.path.exists(cp):
                raise ValueError(f"aux classes file missing: {cp}")
            try:
                with open(cp, "r", encoding="utf-8") as fh:
                    data = json.load(fh)
            except Exception as e:  # noqa: BLE001
                raise ValueError(f"aux classes JSON load failed: {e}")
            source = f"aux-file:{cp}"
    elif os.path.exists(AUX_DEFAULT_CLASSES):
        with open(AUX_DEFAULT_CLASSES, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        source = f"aux-file:{AUX_DEFAULT_CLASSES}"
    elif "phone_stand" in os.path.basename(model_path).lower():
        data = ["phone_stand"]
        source = "aux-builtin-phone_stand"
    else:
        raise ValueError("aux classes config required: set YOLO_ONNX_CLASSES_AUX")
    names = normalize_class_data(data)
    return model_path, names, source, True


try:
    AUX_MODEL_PATH, AUX_CLASS_NAMES, AUX_CLASSES_SOURCE, AUX_ENABLED = load_aux_config()
    AUX_CONFIG_ERROR = None
except Exception as exc:  # noqa: BLE001
    AUX_MODEL_PATH, AUX_CLASS_NAMES, AUX_CLASSES_SOURCE, AUX_ENABLED = "", [], "", False
    AUX_CONFIG_ERROR = f"aux config error: {exc}"

app = FastAPI(title="YunBanZhang Vision (ONNX Runtime)", version="0.1.0")
_session = None
_input_name = None
_output_name = None
_model_error = None
_aux_session = None
_aux_input_name = None
_aux_output_name = None
_aux_error = None
_load_lock = threading.RLock()
_switched_at = None


def load_onnx_session(model_path, class_names):
    p = os.path.abspath(str(model_path or ""))
    if not p or not os.path.isfile(p):
        raise ValueError(f"model missing: {p}; refusing network download")
    if not p.lower().endswith(".onnx"):
        raise ValueError("model file must be .onnx")
    if not class_names:
        raise ValueError("classes config must be non-empty")
    import onnxruntime as ort
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = THREADS
    opts.inter_op_num_threads = 1
    opts.enable_cpu_mem_arena = os.getenv("ORT_CPU_MEM_ARENA", "0") == "1"
    sess = ort.InferenceSession(p, sess_options=opts, providers=["CPUExecutionProvider"])
    out_shape = sess.get_outputs()[0].shape
    if isinstance(out_shape, (list, tuple)) and len(out_shape) >= 2 and isinstance(out_shape[1], int):
        expected = 4 + len(class_names)
        if out_shape[1] != expected:
            raise ValueError(
                f"model classes mismatch: model output channels={out_shape[1]} "
                f"(expects {out_shape[1] - 4} classes), classes config has {len(class_names)}"
            )
    return sess, sess.get_inputs()[0].name, sess.get_outputs()[0].name, p


def get_model():
    global _session, _input_name, _output_name, _model_error
    if _session is not None:
        return _session
    with _load_lock:
        if _session is not None:
            return _session
        if _model_error is not None:
            return None
        if CLASSES_ERROR is not None:
            _model_error = CLASSES_ERROR
            return None
        if not os.path.exists(MODEL_PATH):
            _model_error = f"model missing: {MODEL_PATH}; refusing network download"
            return None
        try:
            sess, inp, out, p = load_onnx_session(MODEL_PATH, CLASS_NAMES)
            _input_name = inp
            _output_name = out
            _session = sess
        except Exception as e:  # noqa: BLE001
            _model_error = str(e)
            _session = None
    return _session


def model_state_locked():
    return {
        "ready": _session is not None,
        "model": MODEL_PATH,
        "classes": list(CLASS_NAMES) if _session is not None else [],
        "classesSource": CLASSES_SOURCE,
        "modelError": _model_error,
        "switchedAt": _switched_at,
        "auxEnabled": bool(AUX_ENABLED),
        "auxReady": _aux_session is not None,
        "auxModel": AUX_MODEL_PATH if AUX_ENABLED else "",
        "auxClasses": list(AUX_CLASS_NAMES) if _aux_session is not None else [],
        "auxClassesSource": AUX_CLASSES_SOURCE,
        "auxError": AUX_CONFIG_ERROR or _aux_error,
    }


def get_aux_model():
    global _aux_session, _aux_input_name, _aux_output_name, _aux_error
    if not AUX_ENABLED:
        return None
    if _aux_session is not None:
        return _aux_session
    with _load_lock:
        if _aux_session is not None:
            return _aux_session
        if AUX_CONFIG_ERROR is not None:
            _aux_error = AUX_CONFIG_ERROR
            return None
        if not os.path.exists(AUX_MODEL_PATH):
            _aux_error = f"aux model missing: {AUX_MODEL_PATH}; refusing network download"
            return None
        try:
            sess, inp, out, p = load_onnx_session(AUX_MODEL_PATH, AUX_CLASS_NAMES)
            _aux_input_name = inp
            _aux_output_name = out
            _aux_session = sess
            _aux_error = None
        except Exception as e:  # noqa: BLE001
            _aux_error = str(e)
            _aux_session = None
    return _aux_session


def resolve_switch_classes(req):
    if req.classesFile is not None and str(req.classesFile).strip():
        p = os.path.abspath(str(req.classesFile).strip())
        if not os.path.isfile(p):
            raise ValueError(f"classes file missing: {p}")
        if not p.lower().endswith(".json"):
            raise ValueError("classes file must be .json")
        try:
            with open(p, "r", encoding="utf-8") as fh:
                data = json.load(fh)
        except Exception as e:  # noqa: BLE001
            raise ValueError(f"classes JSON load failed: {e}")
        return normalize_class_data(data, f"file:{p}"), f"file:{p}"
    if req.classes is not None:
        return normalize_class_data(req.classes, "inline"), "inline"
    if req.classesJson is not None and str(req.classesJson).strip():
        try:
            data = json.loads(str(req.classesJson))
        except Exception as e:  # noqa: BLE001
            raise ValueError(f"invalid classes JSON: {e}")
        return normalize_class_data(data, "inline-json"), "inline-json"
    raise ValueError("classes, classesFile or classesJson required")


class DetectRequest(BaseModel):
    imageBase64: str | None = None
    imageUrl: str | None = None
    labels: list[str] | None = None
    conf: float | None = None


class SwitchModelRequest(BaseModel):
    modelPath: str | None = None
    classes: list[str] | None = None
    classesFile: str | None = None
    classesJson: str | None = None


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


def letterbox(img):
    from PIL import Image
    w, h = img.size
    r = min(INPUT_SIZE / w, INPUT_SIZE / h)
    nw, nh = int(round(w * r)), int(round(h * r))
    resized = img.resize((nw, nh), Image.BILINEAR)
    dw, dh = (INPUT_SIZE - nw) / 2, (INPUT_SIZE - nh) / 2
    left, top = int(round(dw - 0.1)), int(round(dh - 0.1))
    canvas = Image.new("RGB", (INPUT_SIZE, INPUT_SIZE), (114, 114, 114))
    canvas.paste(resized, (left, top))
    return canvas, r, left, top


def iou(box, boxes):
    import numpy as np
    x1 = np.maximum(box[0], boxes[:, 0])
    y1 = np.maximum(box[1], boxes[:, 1])
    x2 = np.minimum(box[2], boxes[:, 2])
    y2 = np.minimum(box[3], boxes[:, 3])
    inter = (x2 - x1).clip(min=0) * (y2 - y1).clip(min=0)
    area = max(0.0, box[2] - box[0]) * max(0.0, box[3] - box[1])
    areas = (boxes[:, 2] - boxes[:, 0]).clip(min=0) * (boxes[:, 3] - boxes[:, 1]).clip(min=0)
    return inter / (area + areas - inter + 1e-9)


def nms_class_aware(boxes, scores, classes, iou_thr):
    keep = []
    for cls in set(classes):
        idx = [i for i, c in enumerate(classes) if c == cls]
        idx.sort(key=lambda i: scores[i], reverse=True)
        while idx:
            cur = idx.pop(0)
            keep.append(cur)
            if not idx:
                break
            ious = iou(boxes[cur], boxes[idx])
            idx = [i for i, v in zip(idx, ious) if float(v) <= iou_thr]
    return keep


def postprocess(output, scale, left, top, orig_w, orig_h, conf, wanted, class_names=None):
    import numpy as np
    names_list = class_names if class_names is not None else CLASS_NAMES
    nc = len(names_list)
    if nc == 0:
        raise ValueError(CLASSES_ERROR or "classes config unavailable")
    pred = np.asarray(output)
    if pred.ndim == 3:
        pred = pred[0]
    expected = 4 + nc
    if pred.shape[0] == expected and pred.shape[1] != expected:
        pred = pred.T
    if pred.shape[1] < expected:
        raise ValueError(f"model output classes mismatch: got channels={pred.shape[1]}, need >= {expected}")
    boxes_xywh = pred[:, :4]
    scores_all = pred[:, 4:4 + nc]
    cls_ids = scores_all.argmax(axis=1)
    scores = scores_all[np.arange(len(cls_ids)), cls_ids]
    mask = scores >= conf
    if not mask.any():
        return []
    boxes_xywh = boxes_xywh[mask]
    scores = scores[mask]
    cls_ids = cls_ids[mask]
    boxes = np.empty_like(boxes_xywh)
    boxes[:, 0] = (boxes_xywh[:, 0] - boxes_xywh[:, 2] / 2 - left) / scale
    boxes[:, 1] = (boxes_xywh[:, 1] - boxes_xywh[:, 3] / 2 - top) / scale
    boxes[:, 2] = (boxes_xywh[:, 0] + boxes_xywh[:, 2] / 2 - left) / scale
    boxes[:, 3] = (boxes_xywh[:, 1] + boxes_xywh[:, 3] / 2 - top) / scale
    boxes[:, [0, 2]] = boxes[:, [0, 2]].clip(0, orig_w)
    boxes[:, [1, 3]] = boxes[:, [1, 3]].clip(0, orig_h)
    keep = nms_class_aware(boxes, scores, cls_ids, NMS_IOU)
    keep.sort(key=lambda i: scores[i], reverse=True)
    detections = []
    for i in keep[:MAX_DET]:
        label = names_list[int(cls_ids[i])]
        if wanted and label not in wanted:
            continue
        xyxy = [float(v) for v in boxes[i]]
        detections.append({
            "label": label,
            "conf": float(scores[i]),
            "bbox": xyxy,
            "center": [(xyxy[0] + xyxy[2]) / 2, (xyxy[1] + xyxy[3]) / 2],
        })
    return detections


@app.on_event("startup")
def preload():
    def _warm():
        get_model()
        get_aux_model()
    threading.Thread(target=_warm, daemon=True).start()


@app.get("/health")
def health():
    exists = os.path.exists(MODEL_PATH)
    with _load_lock:
        ready = _session is not None
        status = "ready" if ready else ("error" if _model_error else "loading")
        out = {
            "ok": exists and status != "error",
            "status": status,
            "ready": ready,
            "model": MODEL_PATH,
            "device": DEVICE,
            "modelReady": ready,
            "modelPresent": exists,
            "modelError": _model_error,
            "classes": list(CLASS_NAMES) if ready else [],
            "classesSource": CLASSES_SOURCE,
            "switchedAt": _switched_at,
            "auxEnabled": bool(AUX_ENABLED),
            "auxReady": _aux_session is not None,
            "auxModel": AUX_MODEL_PATH if AUX_ENABLED else "",
            "auxClasses": list(AUX_CLASS_NAMES) if _aux_session is not None else [],
            "auxClassesSource": AUX_CLASSES_SOURCE,
            "auxError": AUX_CONFIG_ERROR or _aux_error,
        }
    return out


@app.get("/model")
def model_info():
    with _load_lock:
        return {"ok": True, **model_state_locked()}


@app.post("/model/switch")
def model_switch(req: SwitchModelRequest):
    global MODEL_PATH, CLASS_NAMES, CLASSES_SOURCE, CLASSES_ERROR, _session, _input_name, _output_name, _model_error, _switched_at
    with _load_lock:
        previous = model_state_locked()
        try:
            path = os.path.abspath(str(req.modelPath or "").strip())
            if not path or not os.path.isfile(path):
                raise ValueError(f"model missing: {path}; refusing network download")
            if not path.lower().endswith(".onnx"):
                raise ValueError("model file must be .onnx")
            names, source = resolve_switch_classes(req)
            sess, inp, out, resolved = load_onnx_session(path, names)
        except Exception as e:  # noqa: BLE001
            return {
                "ok": False,
                "code": "model_switch_failed",
                "error": str(e),
                "active": model_state_locked(),
                "previous": previous,
            }
        MODEL_PATH = resolved
        CLASS_NAMES = names
        CLASSES_SOURCE = source
        CLASSES_ERROR = None
        _session = sess
        _input_name = inp
        _output_name = out
        _model_error = None
        _switched_at = int(time.time() * 1000)
        return {
            "ok": True,
            "model": {"path": resolved, "classes": list(CLASS_NAMES), "classesSource": CLASSES_SOURCE, "ready": True, "switchedAt": _switched_at},
            "previous": previous,
            "active": model_state_locked(),
        }


@app.post("/detect")
def detect(req: DetectRequest):
    ts = int(time.time() * 1000)
    with _load_lock:
        sess = get_model()
        if sess is None:
            return {"ok": False, "code": "vision_model_unavailable", "error": _model_error or "YOLO 模型不可用", "ts": ts, "detections": []}
        input_name = _input_name
        output_name = _output_name
        class_names = list(CLASS_NAMES)
        model_path = MODEL_PATH
        classes_source = CLASSES_SOURCE
        aux_sess = get_aux_model()
        aux_input_name = _aux_input_name
        aux_output_name = _aux_output_name
        aux_classes = list(AUX_CLASS_NAMES)
        aux_model_path = AUX_MODEL_PATH
        aux_enabled = bool(AUX_ENABLED)
        aux_err = AUX_CONFIG_ERROR or _aux_error
    try:
        import numpy as np
        img = load_image(req)
        conf = max(0.05, min(0.95, req.conf or DEFAULT_CONF))
        canvas, scale, left, top = letterbox(img)
        arr = np.asarray(canvas, dtype=np.float32) / 255.0
        tensor = np.ascontiguousarray(arr.transpose(2, 0, 1)[None])
        output = sess.run([output_name], {input_name: tensor})[0]
        wanted = set(req.labels or [])
        detections = postprocess(output, scale, left, top, img.size[0], img.size[1], conf, wanted, class_names)
        # Aux single-class model (e.g. phone_stand) only merges with the default COCO main model;
        # when a custom main model is hot-switched (e.g. marker_box), keep legacy custom behavior.
        merge_aux = bool(aux_sess is not None and (class_names == COCO_NAMES or os.getenv("YOLO_AUX_WITH_CUSTOM", "0") == "1"))
        if merge_aux:
            try:
                aux_output = aux_sess.run([aux_output_name], {aux_input_name: tensor})[0]
                aux_dets = postprocess(aux_output, scale, left, top, img.size[0], img.size[1], conf, wanted, aux_classes)
                for d in aux_dets:
                    d["source"] = "aux"
                detections.extend(aux_dets)
                detections.sort(key=lambda d: d["conf"], reverse=True)
                detections = detections[:MAX_DET]
            except Exception as aux_exc:  # noqa: BLE001
                aux_err = f"aux inference error: {aux_exc}"
        return {
            "ok": True,
            "ts": ts,
            "model": model_path,
            "classesSource": classes_source,
            "detections": detections,
            "auxEnabled": aux_enabled,
            "auxReady": aux_sess is not None,
            "auxModel": aux_model_path if aux_enabled else "",
            "auxClasses": aux_classes if aux_sess is not None else [],
            "auxError": aux_err,
        }
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "code": "vision_detect_failed", "error": str(e), "ts": ts, "detections": []}
