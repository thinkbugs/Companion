#!/usr/bin/env bash
cd "$(dirname "$0")"
for p in $(netstat -ano | grep -E ':8801|:8802' | grep LISTENING | awk '{print $5}' | sort -u); do
  taskkill //PID "$p" //F >/dev/null 2>&1 && echo "已停止 PID $p"
done
