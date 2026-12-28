#!/usr/bin/env bash
set -euo pipefail

ROOT="${ROOT:-/www/wwwroot/yunbanzhang}"
VISION_DIR="$ROOT/vision"
PYTHON_BIN="${PYTHON_BIN:-python3}"
PIP_INDEX="${PIP_INDEX_URL:-https://pypi.tuna.tsinghua.edu.cn/simple}"
TORCH_INDEX="${TORCH_INDEX_URL:-https://download.pytorch.org/whl/cpu}"
SERVICE_SRC="$VISION_DIR/deploy/yunbanzhang-vision.service"
SERVICE_DST="/etc/systemd/system/yunbanzhang-vision.service"

cd "$VISION_DIR"
echo "[1/6] python: $($PYTHON_BIN --version)"
"$PYTHON_BIN" - <<'PY'
import sys
if sys.version_info < (3, 10):
    print("ERROR: 需要 Python >= 3.10（推荐 3.11/3.12）", file=sys.stderr)
    sys.exit(2)
PY

if [ ! -x "$VISION_DIR/.venv/bin/python" ]; then
  echo "[2/6] creating venv"
  "$PYTHON_BIN" -m venv "$VISION_DIR/.venv"
fi
# shellcheck disable=SC1091
source "$VISION_DIR/.venv/bin/activate"
python -m pip install --upgrade pip -i "$PIP_INDEX"

echo "[3/6] installing torch cpu + vision deps"
if ! python -m pip install --no-cache-dir torch torchvision --index-url "$TORCH_INDEX"; then
  echo "torch cpu index 不可达，回退 PyPI 镜像（可能含 CUDA 包，体积较大）" >&2
  python -m pip install --no-cache-dir torch torchvision -i "$PIP_INDEX"
fi
python -m pip install --no-cache-dir -r requirements.txt -i "$PIP_INDEX"

echo "[4/6] provisioning model"
YOLO_MODEL="$VISION_DIR/yolov8n.pt" bash deploy/provision-model.sh

echo "[5/6] installing systemd unit"
cp "$SERVICE_SRC" "$SERVICE_DST"
systemctl daemon-reload
systemctl enable yunbanzhang-vision.service >/dev/null 2>&1 || true
systemctl restart yunbanzhang-vision.service

echo "[6/6] waiting health and setting endpoint"
NODE_BIN="${NODE_BIN:-/www/server/nodejs/v24.14.0/bin/node}"
[ -x "$NODE_BIN" ] || NODE_BIN="$(command -v node)"
ok=0
for _ in $(seq 1 60); do
  if curl -fsS -m 2 http://127.0.0.1:8090/health >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done
if [ "$ok" != "1" ]; then
  echo "ERROR: vision health 未就绪，查看 journalctl -u yunbanzhang-vision -n 80" >&2
  exit 1
fi
curl -fsS -m 3 http://127.0.0.1:8090/health
echo
"$NODE_BIN" "$VISION_DIR/deploy/set-vision-endpoint.mjs" "http://127.0.0.1:8090"
echo "done. 公网后端需重启以加载 server/job-vision.js：systemctl restart --no-block yunbanzhang-server"
