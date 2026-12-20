#!/usr/bin/env python3
"""Gera os audios da narracao de abertura via SpiderX (voz Capitao Nascimento).

Uso: echo '{"key":"...","scenes":["texto 1","texto 2"]}' | python3 scripts/gerar-narracao.py
A chave vem pelo stdin, nunca fica salva em arquivo.
"""
import json
import os
import sys
import urllib.error
import urllib.request

cfg = json.load(sys.stdin)
key = cfg["key"]
scenes = cfg["scenes"]
out = os.path.join(os.path.dirname(__file__), "..", "public", "audio")
os.makedirs(out, exist_ok=True)

for i, text in enumerate(scenes, 1):
    existing = os.path.join(out, f"intro-{i}.mp3")
    if os.path.exists(existing) and os.path.getsize(existing) > 10000:
        print(i, "ja existe", os.path.getsize(existing), "bytes")
        continue
    req = urllib.request.Request(
        "https://api.spiderx.com.br/api/ai/special-tts/capitao-nascimento",
        data=json.dumps({"text": text}).encode(),
        headers={
            "Content-Type": "application/json",
            "X-API-KEY": key,
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
            "Accept": "application/json",
        },
        method="POST",
    )
    import time

    data = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                data = json.load(r)
            break
        except urllib.error.HTTPError as e:
            print(i, "HTTP", e.code, e.read().decode(errors="replace")[:300])
            sys.exit(1)
        except Exception as e:
            print(i, "tentativa", attempt + 1, "falhou:", type(e).__name__)
            time.sleep(3)
    if data is None:
        print(i, "sem resposta apos 3 tentativas")
        sys.exit(1)
    url = data.get("url") or data.get("audio") or (data.get("data") or {}).get("url")
    if not data.get("success") or not url:
        print(i, "resposta inesperada", str(data)[:300])
        sys.exit(1)
    path = os.path.join(out, f"intro-{i}.mp3")
    import subprocess

    subprocess.run(
        [
            "curl", "-sSL", "--retry", "3", "--max-time", "120",
            "-A", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
            "-o", path, url,
        ],
        check=True,
    )
    print(i, "ok", os.path.getsize(path), "bytes")
