"""Local dashboard. Bind exclusively to loopback; no production access."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from urllib.parse import urlsplit
from engine import run, summarize_local, save_history

ROOT = Path(__file__).resolve().parent
HOST = "127.0.0.1:8765"

class Handler(BaseHTTPRequestHandler):
    def send(self, status, body, content_type="application/json; charset=utf-8"):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'")
        self.end_headers()
        self.wfile.write(body)

    def reply(self, status, data):
        self.send(status, json.dumps(data, ensure_ascii=False).encode())

    def do_GET(self):
        if self.headers.get("Host") != HOST:
            return self.reply(403, {"error":"Host inválido"})
        assets = {"/": ("dashboard.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
                  "/style.css": ("style.css", "text/css"), "/demo.json": ("demo.json", "application/json")}
        asset = assets.get(urlsplit(self.path).path)
        if not asset:
            return self.reply(404, {"error":"Não encontrado"})
        self.send(200, (ROOT / asset[0]).read_bytes(), asset[1] + "; charset=utf-8")

    def do_POST(self):
        if (self.headers.get("Host") != HOST or self.headers.get("Origin") != "http://" + HOST
                or self.headers.get("Content-Type") != "application/json"):
            return self.reply(403, {"error":"Origem inválida"})
        if self.path != "/analyze":
            return self.reply(404, {"error":"Não encontrado"})
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size <= 2_000_000:
                return self.reply(413, {"error":"Arquivo excede o limite de 2 MB"})
            body = json.loads(self.rfile.read(size))
            report = run(body["snapshot"], body.get("enabled"))
            model = body.get("model")
            if model:
                try:
                    report["ai_summary"] = summarize_local(report, model)
                except Exception:
                    report["ai_summary"] = "Ollama indisponível ou modelo não configurado. Análise determinística preservada."
            if body.get("save_history") is True:
                save_history(report)
            self.reply(200, report)
        except (ValueError, KeyError, TypeError):
            self.reply(400, {"error":"Snapshot inválido. Confira campos, códigos, datas e valores em centavos."})
        except OSError:
            self.reply(500, {"error":"Falha ao salvar histórico local."})

    def log_message(self, *_args):
        pass

if __name__ == "__main__":
    print("Central Monteiro: http://" + HOST)
    ThreadingHTTPServer(("127.0.0.1", 8765), Handler).serve_forever()
