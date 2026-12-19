"""Read-only agent orchestration. Standard-library only; no external services."""
from datetime import date, datetime, timezone
from collections import Counter
import json
import re
from pathlib import Path
from urllib.request import Request, build_opener, ProxyHandler, HTTPRedirectHandler

AGENTS = {
    "financeiro": "Financeiro",
    "documental": "Documental",
    "contratos": "Contratos",
    "manutencao": "Manutenção",
    "auditoria": "Auditoria",
}
FIELDS = {
    "payments": {"id", "due", "amount_cents", "paid_cents", "status", "proof"},
    "contracts": {"id", "expires", "signed"},
    "documents": {"id", "sha256", "classified"},
    "maintenance": {"id", "priority", "status"},
}
CODE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
PRIORITY = {"alta": 0, "media": 1, "baixa": 2}


def validate(data):
    if not isinstance(data, dict) or set(data) - (set(FIELDS) | {"as_of"}):
        raise ValueError("Snapshot inválido ou contém campos não autorizados.")
    date.fromisoformat(data["as_of"])
    for section, fields in FIELDS.items():
        if section not in data:
            continue
        rows = data[section]
        if not isinstance(rows, list) or len(rows) > 5000:
            raise ValueError(f"Lista inválida: {section}")
        for row in rows:
            optional = {"reference_date", "payment_date"} if section == "payments" else set()
            if not isinstance(row, dict) or not fields <= set(row) <= fields | optional:
                raise ValueError(f"Campos inválidos em {section}. Use apenas o esquema.")
            if not isinstance(row["id"], str) or not CODE.fullmatch(row["id"]):
                raise ValueError("Identificador inválido; utilize códigos técnicos.")
            if section == "payments":
                date.fromisoformat(row["due"])
                for key in ("reference_date", "payment_date"):
                    if row.get(key) is not None:
                        date.fromisoformat(row[key])
                for key in ("amount_cents", "paid_cents"):
                    if type(row[key]) is not int or not 0 <= row[key] <= 100_000_000_00:
                        raise ValueError("Valores devem ser inteiros em centavos, não negativos.")
                if row["status"] not in ("confirmed", "pending", "unknown") or type(row["proof"]) is not bool:
                    raise ValueError("Pagamento inválido.")
            if section == "contracts":
                date.fromisoformat(row["expires"])
                if type(row["signed"]) is not bool:
                    raise ValueError("Assinatura inválida.")
            if section == "documents":
                if not isinstance(row["sha256"], str) or not re.fullmatch(r"[a-f0-9]{64}", row["sha256"]) or type(row["classified"]) is not bool:
                    raise ValueError("Documento inválido.")
            if section == "maintenance":
                if row["priority"] not in PRIORITY or row["status"] not in ("open", "closed", "unknown"):
                    raise ValueError("Chamado inválido.")
    return data


def run(data, enabled=None):
    validate(data)
    enabled = set(AGENTS if enabled is None else enabled)
    if not enabled <= set(AGENTS):
        raise ValueError("Agente desconhecido.")
    today = date.fromisoformat(data["as_of"])
    findings = []
    coverage = {}
    total_confirmed = 0

    def emit(agent, priority, code, message):
        findings.append(dict(agent=agent, priority=priority, code=code, message=message))

    def rows(section, agent):
        if section not in data:
            coverage[agent] = "sem dados"
            return []
        coverage[agent] = f"{len(data[section])} registro(s) fornecido(s)"
        counts = Counter(row["id"] for row in data[section])
        for code, count in counts.items():
            if count > 1:
                emit(agent, "alta", code, "Identificador repetido: registros excluídos da análise até conciliação.")
        return [r for r in data[section] if counts[r["id"]] == 1]

    if "financeiro" in enabled:
        for p in rows("payments", "financeiro"):
            if p["status"] == "confirmed":
                total_confirmed += p["paid_cents"]
                if not p["proof"]:
                    emit("financeiro", "media", p["id"], "Pagamento registrado como confirmado; comprovante não indicado.")
                if p["paid_cents"] != p["amount_cents"]:
                    emit("financeiro", "media", p["id"], "Valor confirmado diverge da obrigação; conciliar saldo ou extras.")
            elif p["status"] == "pending" and date.fromisoformat(p["due"]) < today:
                emit("financeiro", "alta", p["id"], "Registro pendente após vencimento; confirmar conciliação antes de cobrar.")
            elif p["status"] == "unknown":
                emit("financeiro", "media", p["id"], "Situação desconhecida; ausência de evidência não prova inadimplência.")
    if "documental" in enabled:
        seen = set()
        for d in rows("documents", "documental"):
            if d["sha256"] in seen:
                emit("documental", "media", d["id"], "Hash repetido; conferir duplicidade, preservar originais.")
            seen.add(d["sha256"])
            if not d["classified"]:
                emit("documental", "baixa", d["id"], "Documento ainda não classificado.")
    if "contratos" in enabled:
        for c in rows("contracts", "contratos"):
            delta = (date.fromisoformat(c["expires"]) - today).days
            if delta < 0:
                emit("contratos", "alta", c["id"], "Data de vigência passou; verificar renovação documental.")
            elif delta <= 30:
                emit("contratos", "media", c["id"], f"Vencimento em {delta} dia(s); verificar renovação.")
            if not c["signed"]:
                emit("contratos", "media", c["id"], "Assinatura não confirmada no snapshot.")
    if "manutencao" in enabled:
        for item in rows("maintenance", "manutencao"):
            if item["status"] == "open":
                emit("manutencao", item["priority"], item["id"], "Chamado em aberto; revisar encaminhamento.")
            elif item["status"] == "unknown":
                emit("manutencao", "media", item["id"], "Status do chamado não informado.")
    if "auditoria" in enabled:
        coverage["auditoria"] = "cobertura do snapshot"
        for section in FIELDS:
            if section not in data:
                emit("auditoria", "media", section, "Fonte não fornecida; não é possível verificar esta área.")
        if "payments" in data and "documents" not in data:
            emit("auditoria", "media", "evidencias", "Conciliação documental indisponível; totais não são extrato bancário.")

    findings.sort(key=lambda f: (PRIORITY[f["priority"]], f["agent"], f["code"]))
    counts = Counter(f["priority"] for f in findings)
    return {
        "as_of": today.isoformat(), "coverage": coverage, "findings": findings,
        "confirmed_cents": total_confirmed if "financeiro" in enabled and "payments" in data else None,
        "supervisor": {"alta": counts["alta"], "media": counts["media"], "baixa": counts["baixa"],
                       "next": findings[0]["message"] if findings else "Nenhum alerta nos dados fornecidos; não prova ausência de problemas."},
    }


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def summarize_local(report, model):
    """Only aggregate statistics are supplied to Ollama, never IDs/documents."""
    if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,100}", model):
        raise ValueError("Modelo inválido.")
    payload = {
        "model": model, "stream": False,
        "prompt": "Resuma estes indicadores em português em até 4 frases. Não invente fatos, não recomende cobrança automática. "
        + json.dumps({"data": report["as_of"], "prioridades": {k: report["supervisor"][k] for k in PRIORITY},
                      "cobertura": report["coverage"]}, ensure_ascii=False),
        "options": {"temperature": 0.1, "num_predict": 250},
    }
    opener = build_opener(ProxyHandler({}), NoRedirect())
    req = Request("http://127.0.0.1:11434/api/generate", data=json.dumps(payload).encode(),
                  headers={"Content-Type": "application/json"})
    with opener.open(req, timeout=30) as resp:
        result = json.loads(resp.read(200_000))
    return str(result["response"])[:3000]


def save_history(report, path=None):
    path = path or Path.home() / ".monteiro-agents" / "history.jsonl"
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Aggregate only, not findings, codes, totals, model output or raw input.
    entry = {"run_at": datetime.now(timezone.utc).isoformat(), "as_of": report["as_of"],
             "priority": {k: report["supervisor"][k] for k in PRIORITY}, "coverage": report["coverage"]}
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
    return entry
