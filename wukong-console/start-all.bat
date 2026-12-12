@echo off
setlocal
cd /d "%~dp0"

if not exist "web\dist\index.html" (
  echo [1/2] 构建前端...
  pushd web
  call npm install --registry=https://registry.npmmirror.com
  call npm run build
  popd
)

echo [2/2] 启动数据面与后台管理中心...
start "Wukong Hub" cmd /k "node hub\index.js"
timeout /t 1 >nul
start "Wukong Console" cmd /k "node server\index.js"

echo.
echo 管理台: http://127.0.0.1:8801/
echo 数据面: http://127.0.0.1:8802/
echo 初始账号见 console.config.json
echo.
