#!/usr/bin/env bash
set -euo pipefail

ROOT="${ROOT:-/www/wwwroot/yunbanzhang}"
MODEL="${YOLO_MODEL:-$ROOT/vision/yolov8n.pt}"
SHA="f59b3d833e2ff32e194b5bb8e08d211dc7c5bdf144b90d2c8412c47ccfc83b36"
URLS=(
  "https://ghfast.top/https://github.com/ultralytics/assets/releases/download/v8.4.0/yolov8n.pt"
  "https://gh-proxy.com/https://github.com/ultralytics/assets/releases/download/v8.4.0/yolov8n.pt"
  "https://github.com/ultralytics/assets/releases/download/v8.4.0/yolov8n.pt"
)

mkdir -p "$(dirname "$MODEL")"
check() {
  [ -f "$MODEL" ] || return 1
  local got
  got="$(sha256sum "$MODEL" | awk '{print $1}')"
  [ "$got" = "$SHA" ]
}

if check; then
  echo "model ok: $MODEL"
  exit 0
fi

for u in "${URLS[@]}"; do
  echo "downloading model from $u"
  if curl -fSL --connect-timeout 20 --max-time 600 -o "$MODEL.part" "$u"; then
    got="$(sha256sum "$MODEL.part" | awk '{print $1}')"
    if [ "$got" = "$SHA" ]; then
      mv "$MODEL.part" "$MODEL"
      echo "model provisioned: $MODEL"
      exit 0
    fi
    echo "sha256 mismatch from $u (got $got)" >&2
  fi
  rm -f "$MODEL.part"
done

echo "ERROR: yolov8n.pt 下载失败或校验不通过；请手工放置模型并确保 sha256=$SHA" >&2
exit 1
