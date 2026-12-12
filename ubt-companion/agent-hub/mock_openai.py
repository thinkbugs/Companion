#!/usr/bin/env python3
"""Tiny OpenAI-compatible mock for adapter testing."""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class H(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        print("[mock-openai]", fmt % args)

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n).decode("utf-8")) if n else {}
        messages = body.get("messages") or []
        prompt = messages[-1].get("content", "") if messages else ""
        text = "OpenAI 兼容适配器测试回复：已收到「%s」。这里是本地模拟模型输出。" % prompt
        data = json.dumps({"choices": [{"message": {"role": "assistant", "content": text}}]},
                          ensure_ascii=False).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    print("mock openai on 9001")
    ThreadingHTTPServer(("127.0.0.1", 9001), H).serve_forever()
