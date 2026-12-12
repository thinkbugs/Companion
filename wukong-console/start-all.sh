#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

if [ ! -d node_modules/ws ]; then
  echo "[1/3] 安装后端依赖..."
  npm install --registry=https://registry.npmmirror.com
fi

if [ ! -f web/dist/index.html ]; then
  echo "[2/3] 构建前端..."
  (cd web && npm install --registry=https://registry.npmmirror.com && npm run build)
fi

echo "[3/3] 启动统一后端（含 AIControl 运行时）与 Alpha Mini 数据面..."
nohup node hub/index.js > data/hub.log 2>&1 &
echo $! > data/hub.pid
sleep 1
nohup node server/index.js > data/server.log 2>&1 &
echo $! > data/server.pid
sleep 2

echo ""
echo "管理台: http://127.0.0.1:8801/"
echo "OTA   : http://127.0.0.1:8801/xiaozhi/ota/"
echo "数据面: http://127.0.0.1:8802/"
echo "日志  : data/server.log / data/hub.log"
