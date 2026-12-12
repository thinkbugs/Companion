# ubt · Alpha Mini 开发 CLI

局域网设备状态查询、动作 / 表情 / 语音下发与发现工具。

## 依赖

- Python 3.10+
- `websockets`
- 优必选 Alpha Mini 厂商 Python SDK（`mini`，不在本仓库内）

```bash
pip install -r requirements.txt
```

## 配置

在仓库根目录：

```bash
cp config.example.json config.json
# 修改 ip / port / serial
```

## 用法

```bash
python -m ubt scan
python -m ubt status
python -m ubt actions --limit 20
python -m ubt say "你好"
python -m ubt action 019
python -m ubt dance custom_0035
python -m ubt expression codemao13
python -m ubt shell "uname -a"
python -m ubt move left --step 1 --yes
```

所有设备命令直连局域网机器人；失败时如实返回，不伪造成功。`move` 需要显式 `--yes`。
