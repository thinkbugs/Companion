@echo off
cd /d %~dp0
set PROTOCOL_BUFFERS_PYTHON_IMPLEMENTATION=python
:loop
python cloud_agent.py >> cloud_agent.log 2>&1
echo agent exited, restart in 5s >> cloud_agent.log
timeout /t 5 /nobreak >nul
goto loop
