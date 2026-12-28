#!/usr/bin/env python3
"""Train single-class phone_stand YOLOv8n from real frames + synthetic augmentation.

Based on the marker_box recipe: transfer from vision/yolov8n.pt, train in a temp
dataset/run directory, export ONNX opset 12, then copy only model/classes/meta
artifacts into vision/models/.
"""
import argparse
import hashlib
import json
import os
import random
import shutil
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageEnhance, ImageFilter, ImageOps


POSITIVE_FRAMES = {
    "f4.jpg": [545, 170, 639, 468],
    "f5.jpg": [500, 168, 625, 470],
    "f7.jpg": [592, 100, 639, 480],
    "f10.jpg": [568, 140, 639, 480],
    "f13.jpg": [570, 100, 639, 480],
}
HELDOUT = "f5.jpg"
TRAIN_POSITIVES = ["f4.jpg", "f7.jpg", "f10.jpg", "f13.jpg"]
NEGATIVE_FRAMES = ["f1.jpg", "f2.jpg", "f3.jpg"]


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def clip_box(box, w, h):
    x1 = max(0.0, min(float(w), float(box[0])))
    y1 = max(0.0, min(float(h), float(box[1])))
    x2 = max(0.0, min(float(w), float(box[2])))
    y2 = max(0.0, min(float(h), float(box[3])))
    if x2 - x1 < 8 or y2 - y1 < 12:
        return None
    return [x1, y1, x2, y2]


def yolo_line(box, w, h):
    x1, y1, x2, y2 = box
    cx = (x1 + x2) / 2.0 / w
    cy = (y1 + y2) / 2.0 / h
    bw = (x2 - x1) / w
    bh = (y2 - y1) / h
    return f"0 {cx:.6f} {cy:.6f} {bw:.6f} {bh:.6f}"


def augment_geometric(img, box, rng):
    w, h = img.size
    s = rng.uniform(0.88, 1.12)
    nw, nh = max(1, int(round(w * s))), max(1, int(round(h * s)))
    resized = img.resize((nw, nh), Image.BILINEAR)
    tx = rng.uniform(-28, 28)
    ty = rng.uniform(-22, 22)
    arr = np.asarray(img, dtype=np.float32)
    mean = tuple(int(v) for v in arr.reshape(-1, 3).mean(axis=0))
    canvas = Image.new("RGB", (w, h), mean)
    ox = int(round((w - nw) / 2.0 + tx))
    oy = int(round((h - nh) / 2.0 + ty))
    canvas.paste(resized, (ox, oy))
    if box is not None:
        b = [box[0] * s + ox, box[1] * s + oy, box[2] * s + ox, box[3] * s + oy]
        if rng.random() < 0.5:
            canvas = ImageOps.mirror(canvas)
            b = [w - b[2], b[1], w - b[0], b[3]]
        b = clip_box(b, w, h)
    else:
        if rng.random() < 0.5:
            canvas = ImageOps.mirror(canvas)
        b = None
    if rng.random() < 0.75:
        canvas = ImageEnhance.Brightness(canvas).enhance(rng.uniform(0.72, 1.28))
    if rng.random() < 0.75:
        canvas = ImageEnhance.Contrast(canvas).enhance(rng.uniform(0.75, 1.25))
    if rng.random() < 0.35:
        canvas = ImageEnhance.Color(canvas).enhance(rng.uniform(0.8, 1.2))
    if rng.random() < 0.35:
        canvas = canvas.filter(ImageFilter.GaussianBlur(radius=rng.uniform(0.4, 1.4)))
    if rng.random() < 0.15:
        canvas = canvas.filter(ImageFilter.GaussianBlur(radius=rng.uniform(1.4, 2.0)))
    return canvas, b


def hard_negative_crop(img, box, rng):
    w, h = img.size
    x1, y1, x2, y2 = box
    # Crop a region that does not overlap the phone-stand bbox (mostly left/table/ceiling).
    max_right = max(160, int(x1) - 12)
    cw = rng.randint(220, max(240, min(520, max_right)))
    ch = rng.randint(160, min(420, h))
    cx0 = rng.randint(0, max(0, max_right - cw))
    cy0 = rng.randint(0, max(0, h - ch))
    crop = img.crop((cx0, cy0, cx0 + cw, cy0 + ch)).resize((640, 480), Image.BILINEAR)
    return augment_geometric(crop, None, rng)[0]


def paste_positive_on_negative(pos_img, pos_box, neg_img, rng):
    w, h = pos_img.size
    x1, y1, x2, y2 = pos_box
    pad = 4
    cx1, cy1 = max(0, int(x1) - pad), max(0, int(y1) - pad)
    cx2, cy2 = min(w, int(x2) + pad), min(h, int(y2) + pad)
    patch = pos_img.crop((cx1, cy1, cx2, cy2))
    scale = rng.uniform(0.78, 1.05)
    pw, ph = max(12, int(patch.width * scale)), max(16, int(patch.height * scale))
    if pw >= w - 20 or ph >= h - 20:
        scale *= 0.8
        pw, ph = max(12, int(patch.width * scale)), max(16, int(patch.height * scale))
    patch = patch.resize((pw, ph), Image.BILINEAR)
    if rng.random() < 0.5:
        patch = ImageOps.mirror(patch)
    canvas = neg_img.copy()
    # Bias placement to right side / mid-height like the real station, but keep random.
    ox = rng.randint(max(0, w - pw - 80), max(0, w - pw)) if rng.random() < 0.7 else rng.randint(0, max(0, w - pw))
    oy = rng.randint(max(0, 80), max(0, h - ph - 20)) if rng.random() < 0.7 else rng.randint(0, max(0, h - ph))
    canvas.paste(patch, (ox, oy))
    box = clip_box([ox, oy, ox + pw, oy + ph], w, h)
    if box is None:
        return None, None
    if rng.random() < 0.7:
        canvas = ImageEnhance.Brightness(canvas).enhance(rng.uniform(0.85, 1.15))
    return canvas, box


def write_sample(root, split, name, img, box):
    img_dir = root / "images" / split
    lab_dir = root / "labels" / split
    img_dir.mkdir(parents=True, exist_ok=True)
    lab_dir.mkdir(parents=True, exist_ok=True)
    img.save(img_dir / f"{name}.jpg", quality=92)
    label = yolo_line(box, img.width, img.height) if box is not None else ""
    (lab_dir / f"{name}.txt").write_text(label, encoding="utf-8")


def build_dataset(frames_dir, data_root, seed, pos_aug, neg_aug, hard_neg_count, paste_count):
    rng = random.Random(seed)
    images = {name: Image.open(frames_dir / name).convert("RGB") for name in list(TRAIN_POSITIVES) + NEGATIVE_FRAMES}
    for name, img in images.items():
        if img.size != (640, 480):
            raise RuntimeError(f"frame {name} size={img.size}, expected 640x480")

    # Positives: 1 original + pos_aug augmented; deterministic 1/8 into val.
    pos_train = pos_val = 0
    for name in TRAIN_POSITIVES:
        base = images[name]
        box = POSITIVE_FRAMES[name]
        stem = Path(name).stem
        orig = Image.open(frames_dir / name).convert("RGB")
        if pos_val % (pos_aug + 1) == pos_aug:
            write_sample(data_root, "val", f"{stem}_orig", orig, clip_box(box, 640, 480))
            pos_val += 1
        else:
            write_sample(data_root, "train", f"{stem}_orig", orig, clip_box(box, 640, 480))
            pos_train += 1
        for i in range(pos_aug):
            aug_img, aug_box = augment_geometric(base, box, rng)
            if aug_box is None:
                continue
            split = "val" if (i % 8 == 7) else "train"
            write_sample(data_root, split, f"{stem}_aug{i:02d}", aug_img, aug_box)
            if split == "val":
                pos_val += 1
            else:
                pos_train += 1

    # Negatives from ceiling frames (empty labels)
    neg_train = neg_val = 0
    for name in NEGATIVE_FRAMES:
        base = images[name]
        stem = Path(name).stem
        write_sample(data_root, "train", f"{stem}_orig", base, None)
        neg_train += 1
        for i in range(neg_aug):
            aug_img, _ = augment_geometric(base, None, rng)
            split = "val" if (i % 5 == 4) else "train"
            write_sample(data_root, split, f"{stem}_aug{i:02d}", aug_img, None)
            if split == "val":
                neg_val += 1
            else:
                neg_train += 1

    # Hard-negative crops from training positives that exclude the phone-stand bbox.
    hard_train = hard_val = 0
    for name in TRAIN_POSITIVES:
        base = images[name]
        box = POSITIVE_FRAMES[name]
        stem = Path(name).stem
        for i in range(max(1, hard_neg_count // len(TRAIN_POSITIVES))):
            crop = hard_negative_crop(base, box, rng)
            split = "val" if (i % 6 == 5) else "train"
            write_sample(data_root, split, f"negcrop_{stem}_{i:02d}", crop, None)
            if split == "val":
                hard_val += 1
            else:
                hard_train += 1

    # Paste phone-stand patches onto negative background frames (copy-paste augmentation).
    paste_train = paste_val = 0
    for i in range(paste_count):
        pos_name = rng.choice(TRAIN_POSITIVES)
        neg_name = rng.choice(NEGATIVE_FRAMES)
        pos_img = images[pos_name]
        neg_img = images[neg_name]
        canvas, box = paste_positive_on_negative(pos_img, POSITIVE_FRAMES[pos_name], neg_img, rng)
        if canvas is None or box is None:
            continue
        split = "val" if (i % 6 == 5) else "train"
        write_sample(data_root, split, f"paste_{i:02d}", canvas, box)
        if split == "val":
            paste_val += 1
        else:
            paste_train += 1

    data_yaml = data_root / "data.yaml"
    data_yaml.write_text(
        "path: " + str(data_root).replace("\\", "/") + "\n"
        "train: images/train\n"
        "val: images/val\n"
        "names:\n  0: phone_stand\n",
        encoding="utf-8",
    )
    counts = {
        "train": {"positive_original": len(TRAIN_POSITIVES), "positive_aug": pos_train, "negative_aug": neg_train, "hard_negative_crops": hard_train, "paste_composite": paste_train},
        "val": {"positive_original": pos_val, "positive_aug": pos_val, "negative_aug": neg_val, "hard_negative_crops": hard_val, "paste_composite": paste_val},
    }
    # recompute simple totals from files
    counts["train_total"] = len(list((data_root / "images" / "train").glob("*.jpg")))
    counts["val_total"] = len(list((data_root / "images" / "val").glob("*.jpg")))
    return data_yaml, counts


def predict_image(model, img_path, conf=0.25):
    res = model.predict(source=str(img_path), imgsz=640, conf=conf, iou=0.7, device="cpu", verbose=False)
    out = []
    if res:
        r = res[0]
        names = r.names if hasattr(r, "names") and r.names else {0: "phone_stand"}
        boxes = getattr(r, "boxes", None)
        if boxes is not None and len(boxes) > 0:
            cls_list = boxes.cls.tolist() if hasattr(boxes, "cls") else []
            conf_list = boxes.conf.tolist() if hasattr(boxes, "conf") else []
            xyxy_list = boxes.xyxy.tolist() if hasattr(boxes, "xyxy") else []
            for c, s, xy in zip(cls_list, conf_list, xyxy_list):
                out.append({"label": names.get(int(c), str(int(c))) if isinstance(names, dict) else str(names[int(c)]), "conf": round(float(s), 4), "bbox": [round(float(v), 1) for v in xy]})
    out.sort(key=lambda d: d["conf"], reverse=True)
    return out


def box_iou(a, b):
    x1 = max(a[0], b[0]); y1 = max(a[1], b[1]); x2 = min(a[2], b[2]); y2 = min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    ua = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1]) + max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1]) - inter
    return inter / ua if ua > 0 else 0.0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--frames-dir", default="C:/temp/phone_stand_frames")
    ap.add_argument("--base-model", default="vision/yolov8n.pt")
    ap.add_argument("--out-dir", default="vision/models")
    ap.add_argument("--epochs", type=int, default=30)
    ap.add_argument("--train-imgsz", type=int, default=384)
    ap.add_argument("--export-imgsz", type=int, default=640)
    ap.add_argument("--imgsz", type=int, default=640, help="alias for export imgsz if provided")
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--seed", type=int, default=20261219)
    ap.add_argument("--pos-aug", type=int, default=40)
    ap.add_argument("--neg-aug", type=int, default=16)
    ap.add_argument("--hard-neg", type=int, default=48)
    ap.add_argument("--paste", type=int, default=24)
    ap.add_argument("--keep-temp", action="store_true")
    args = ap.parse_args()

    root = Path(__file__).resolve().parent.parent
    frames_dir = Path(args.frames_dir)
    base_model = Path(args.base_model)
    if not base_model.is_absolute():
        base_model = (root / base_model).resolve()
    out_dir = Path(args.out_dir)
    if not out_dir.is_absolute():
        out_dir = (root / out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    for name in list(POSITIVE_FRAMES) + NEGATIVE_FRAMES:
        if not (frames_dir / name).is_file():
            raise SystemExit(f"missing frame: {frames_dir / name}")

    tmp_root = Path(tempfile.mkdtemp(prefix="phone_stand_train_"))
    data_root = tmp_root / "dataset"
    run_dir = tmp_root / "runs"
    data_yaml, counts = build_dataset(frames_dir, data_root, args.seed, args.pos_aug, args.neg_aug, args.hard_neg, args.paste)
    print("[dataset]", json.dumps(counts, ensure_ascii=False), flush=True)

    from ultralytics import YOLO

    model = YOLO(str(base_model))
    train_imgsz = int(args.train_imgsz or args.imgsz)
    export_imgsz = int(args.export_imgsz or args.imgsz)
    train_res = model.train(
        data=str(data_yaml),
        epochs=args.epochs,
        imgsz=train_imgsz,
        batch=args.batch,
        device="cpu",
        workers=0,
        project=str(run_dir),
        name="phone_stand",
        exist_ok=True,
        pretrained=True,
        patience=12,
        seed=args.seed,
        deterministic=True,
        plots=False,
        verbose=False,
        cache=False,
        amp=False,
    )
    save_dir = Path(getattr(train_res, "save_dir", run_dir / "phone_stand"))
    best_pt = save_dir / "weights" / "best.pt"
    last_pt = save_dir / "weights" / "last.pt"
    if not best_pt.is_file():
        best_pt = last_pt
    if not best_pt.is_file():
        raise RuntimeError(f"best.pt missing under {save_dir}")

    best_model = YOLO(str(best_pt))
    val_frames = list(TRAIN_POSITIVES) + [HELDOUT]
    eval_at = {}
    for conf in (0.1, 0.25, 0.35, 0.5):
        per = {}
        for name in val_frames + NEGATIVE_FRAMES:
            dets = predict_image(best_model, frames_dir / name, conf=conf)
            gt = POSITIVE_FRAMES.get(name)
            top = dets[0] if dets else None
            per[name] = {
                "detections": dets[:3],
                "maxConf": top["conf"] if top else 0.0,
                "iou": round(box_iou(top["bbox"], gt), 4) if (top and gt) else None,
                "gt": gt if gt else None,
            }
        eval_at[str(conf)] = per

    heldout = HELDOUT
    heldout_result = {
        "frame": heldout,
        "gt_bbox": POSITIVE_FRAMES[heldout],
        "conf_0_10": eval_at["0.1"][heldout],
        "conf_0_25": eval_at["0.25"][heldout],
        "conf_0_35": eval_at["0.35"][heldout],
        "conf_0_5": eval_at["0.5"][heldout],
    }
    negatives_result = {}
    for name in NEGATIVE_FRAMES:
        negatives_result[name] = {
            "conf_0_10": eval_at["0.1"][name]["detections"],
            "conf_0_25": eval_at["0.25"][name]["detections"],
            "conf_0_35": eval_at["0.35"][name]["detections"],
        }

    export_path = Path(YOLO(str(best_pt)).export(format="onnx", imgsz=export_imgsz, opset=12, simplify=False, dynamic=False, device="cpu"))
    out_onnx = out_dir / "phone_stand_yolov8n.onnx"
    out_pt = out_dir / "phone_stand_yolov8n.pt"
    out_classes = out_dir / "phone_stand_classes.json"
    out_meta = out_dir / "phone_stand_train_meta.json"
    shutil.copyfile(export_path, out_onnx)
    shutil.copyfile(best_pt, out_pt)
    out_classes.write_text(json.dumps(["phone_stand"], ensure_ascii=False) + "\n", encoding="utf-8")

    metrics = {}
    try:
        rd = getattr(train_res, "results_dict", None) or {}
        metrics = {k: (float(v) if isinstance(v, (int, float)) else v) for k, v in rd.items() if isinstance(v, (int, float))}
    except Exception:  # noqa: BLE001
        metrics = {}

    meta = {
        "model": "phone_stand_yolov8n.onnx",
        "pt_model": "phone_stand_yolov8n.pt",
        "classes": ["phone_stand"],
        "classes_file": "phone_stand_classes.json",
        "created_at": __import__("time").strftime("%Y-%m-%dT%H:%M:%S"),
        "base_model": "vision/yolov8n.pt",
        "base_model_sha256": sha256_file(base_model),
        "task": "detect",
        "single_class": True,
        "input_size": export_imgsz,
        "opset": 12,
        "dynamic": False,
        "source_frames": str(frames_dir).replace("\\", "/"),
        "positive_frames": POSITIVE_FRAMES,
        "train_frames": TRAIN_POSITIVES,
        "heldout_frame": HELDOUT,
        "heldout_bbox": POSITIVE_FRAMES[HELDOUT],
        "negative_frames": NEGATIVE_FRAMES,
        "dataset": {
            "seed": args.seed,
            "counts": counts,
            "augmentations": [
                "random scale 0.88-1.12 + translate ±28/±22px + horizontal flip 0.5",
                "brightness 0.72-1.28, contrast 0.75-1.25, color 0.8-1.2",
                "gaussian blur 0.4-2.0px",
                "ceiling negative frames f1/f2/f3 augmented (empty labels)",
                "hard-negative crops from positive frames excluding phone_stand bbox",
                "copy-paste phone_stand bbox patches onto negative frames",
            ],
            "train_total": counts["train_total"],
            "val_total": counts["val_total"],
        },
        "training": {
            "epochs": args.epochs,
            "train_imgsz": train_imgsz,
            "export_imgsz": export_imgsz,
            "batch": args.batch,
            "device": "cpu",
            "base": "vision/yolov8n.pt",
            "seed": args.seed,
            "patience": 12,
            "note": "CPU environment lacks AVX/torch capability; trained at train_imgsz and exported at export_imgsz for ORT 640 input; held-out evaluated at export_imgsz.",
            "metrics": metrics,
        },
        "heldout": heldout_result,
        "negatives": negatives_result,
        "eval_frames": {name: {"conf_0_25": eval_at["0.25"][name], "conf_0_35": eval_at["0.35"][name]} for name in val_frames},
        "hashes": {
            "onnx": {"path": "vision/models/phone_stand_yolov8n.onnx", "bytes": out_onnx.stat().st_size, "sha256": sha256_file(out_onnx)},
            "pt": {"path": "vision/models/phone_stand_yolov8n.pt", "bytes": out_pt.stat().st_size, "sha256": sha256_file(out_pt)},
            "classes": {"path": "vision/models/phone_stand_classes.json", "bytes": out_classes.stat().st_size, "sha256": sha256_file(out_classes)},
        },
        "limitations": [
            "仅 4 张真实训练帧（f4/f7/f10/f13）+ 合成增强；held-out 仅 1 张真实帧（f5），样本量极小，泛化能力有限。",
            "适用场景为当前工位/相近机位与手机支架（黑色夹头+杆+底座），换桌/换支架/遮挡/光照变化可能漏检或误检。",
            "COCO 主模型继续负责常见物体（keyboard/cup/person 等），phone_stand 由 aux 单类模型提供。",
        ],
    }
    out_meta.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("[heldout]", json.dumps(heldout_result, ensure_ascii=False), flush=True)
    print("[negatives]", json.dumps(negatives_result, ensure_ascii=False), flush=True)
    print("[metrics]", json.dumps(metrics, ensure_ascii=False), flush=True)
    print("[output]", json.dumps(meta["hashes"], ensure_ascii=False), flush=True)
    if not args.keep_temp:
        shutil.rmtree(tmp_root, ignore_errors=True)


if __name__ == "__main__":
    main()
