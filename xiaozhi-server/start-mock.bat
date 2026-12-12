@echo off
chcp 65001 >nul
title 云班长 · 本地服务端（模拟模式）
cd /d %~dp0
set XIAOZHI_MOCK_PROVIDERS=1
echo 模拟模式：ASR/TTS/LLM 均为本地测试实现，不会调用厂商接口。
node server.js
pause
