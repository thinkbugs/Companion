# Vision 边缘服务（P0）

FastAPI + YOLOv8n。机器人端不做推理，后台通过 `settings.vision.endpoint` 调用。

## 安装（建议 Python 3.12）

```bash
cd vision
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
```

> 本机当前只有 Python 3.14/3.15，PyTorch/ultralytics 轮子可能不可用；服务会启动但 `/health` 返回 `ok:false` 并给出错误，不会伪造检测。

## 启动

```bash
# 预置权重到 vision/yolov8n.pt 后再启动；请求路径不联网下载
set YOLO_MODEL=%CD%\yolov8n.pt
uvicorn app:app --host 0.0.0.0 --port 8099
```

启动时后台线程加载模型；`/health` 立即返回 `loading/ready`，不会等待模型加载。

## 接口

- `GET /health` → `{ok, model, device, classes?}`；模型不可用时 `ok:false`。
- `POST /detect` `{imageBase64|imageUrl, labels?, conf?}` → `{ok, ts, model, detections:[{label,conf,bbox,center}]}`。

## 后台配置

Admin → 视觉服务 → Endpoint 填 `http://<边缘机IP>:8099`，保存后 health 会显示在线/离线。
`see`/`find` 工具通过该服务；不可用时返回 `ok:false`，接待流程可降级为人脸/IR 触发。

## ORT 服务与辅助模型（phone_stand aux）

`vision/app_ort.py` 支持主模型（默认 COCO 80）+ 可选单类辅助模型同时推理：

```bash
# 主模型 COCO + 辅助手机支架（默认 aux 路径不存在则自动禁用；也可显式指定）
cd vision
YOLO_ONNX_MODEL=/abs/path/vision/yolov8n.onnx \
YOLO_ONNX_MODEL_AUX=/abs/path/vision/models/phone_stand_yolov8n.onnx \
YOLO_ONNX_CLASSES_AUX=/abs/path/vision/models/phone_stand_classes.json \
.venv-ort/bin/python -m uvicorn app_ort:app --host 127.0.0.1 --port 8090
```

- 若未设置 `YOLO_ONNX_MODEL_AUX`，当 `vision/models/phone_stand_yolov8n.onnx` 存在时默认自动启用（`YOLO_ONNX_MODEL_AUX_DISABLE=1` 可关闭，`YOLO_AUX_AUTO=0` 可关闭自动发现）；`YOLO_ONNX_CLASSES_AUX` 可填 JSON 文件路径或内联 JSON（未填时默认读 `vision/models/phone_stand_classes.json`）。
- `/health` 新增 `auxEnabled/auxReady/auxModel/auxClasses/auxClassesSource/auxError`；`/detect` 返回合并后的 detections（aux 检测带 `source:"aux"`）及 `auxModel/auxClasses`。
- 仅当主模型为默认 COCO 80 时合并 aux（避免影响 `/model/switch` 到 marker_box 等自定义主模型的行为；设 `YOLO_AUX_WITH_CUSTOM=1` 可强制合并）。
- 手机支架模型训练/指标/限制见 `vision/models/README.md`；部署 unit 示例见 `vision/deploy/yunbanzhang-vision-ort.service.example`（需主控上传 `app_ort.py`、模型/classes 并为 `yunbanzhang-vision-ort` 加 env 后重启 8090）。
