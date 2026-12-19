"use strict";
const $ = (id) => document.getElementById(id);
let snapshot = null;
function setSnapshot(data, label) {
  snapshot = data;
  $("source").textContent = label;
  $("status").textContent = "";
  $("run").disabled = false;
}
$("demo").addEventListener("click", async () => {
  try {
    const response = await fetch("/demo.json");
    if (!response.ok) throw new Error("Demonstração indisponível");
    setSnapshot(await response.json(), "Dados fictícios de demonstração");
  } catch (err) { $("status").textContent = err.message; }
});
$("file").addEventListener("change", async () => {
  const file = $("file").files[0];
  if (!file) return;
  try {
    if (file.size > 2000000) throw new Error("Arquivo excede 2 MB");
    setSnapshot(JSON.parse(await file.text()), "Snapshot importado localmente");
  } catch (err) {
    snapshot = null;
    $("source").textContent = "Arquivo inválido";
    $("run").disabled = true;
    $("status").textContent = err.message;
  }
});
$("run").addEventListener("click", async () => {
  $("run").disabled = true;
  $("status").textContent = "Executando agentes…";
  try {
    const enabled = [...document.querySelectorAll("fieldset input:checked")].map((el) => el.value);
    const response = await fetch("/analyze", {method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({snapshot, enabled, model:$("model").value.trim(), save_history:$("history").checked})});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    $("high").textContent = result.supervisor.alta;
    $("medium").textContent = result.supervisor.media;
    $("low").textContent = result.supervisor.baixa;
    $("total").textContent = result.confirmed_cents === null ? "—" : (result.confirmed_cents/100).toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
    $("coverage").textContent = Object.entries(result.coverage).map(([agent, detail])=>agent+": "+detail).join(" • ");
    $("next").textContent = result.supervisor.next;
    $("summary").textContent = result.ai_summary || "";
    $("findings").replaceChildren();
    for (const item of result.findings) {
      const div = document.createElement("div"); div.className = "entry";
      const tag = document.createElement("span"); tag.className = "tag " + item.priority; tag.textContent = item.priority;
      const title = document.createElement("strong"); title.textContent = item.agent + " · " + item.code;
      const text = document.createElement("p"); text.textContent = item.message;
      div.append(tag,title,text); $("findings").append(div);
    }
    if (!result.findings.length) $("findings").textContent = "Nenhuma ocorrência nos dados fornecidos.";
    $("status").textContent = "Análise concluída.";
  } catch (err) { $("status").textContent = err.message; }
  finally { $("run").disabled = !snapshot; }
});
