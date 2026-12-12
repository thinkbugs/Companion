@echo off
chcp 65001 >nul
title 云班长 · 小智本地服务端
cd /d %~dp0
if not exist node_modules (
  echo 首次运行，正在安装依赖...
  call npm install --no-audit --no-fund || goto :fail
)
node server.js
if errorlevel 1 goto :fail
exit /b 0
:fail
echo.
echo 服务端已退出，请检查上面的错误信息。
pause
