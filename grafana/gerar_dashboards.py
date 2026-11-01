import json
from pathlib import Path

OUT = Path(__file__).parent / "dashboards"
DS = {"type": "prometheus", "uid": "prometheus"}
_id = 0


def pid():
    global _id
    _id += 1
    return _id


def target(expr, legend="", fmt=None, instant=False, ref="A"):
    t = {"datasource": DS, "expr": expr, "legendFormat": legend, "refId": ref}
    if fmt:
        t["format"] = fmt
    if instant:
        t["instant"] = True
        t["range"] = False
    return t


def stat(title, expr, x, y, w=4, h=4, unit="short", decimals=0, thresholds=None):
    return {
        "id": pid(), "type": "stat", "title": title, "datasource": DS, "gridPos": {"x": x, "y": y, "w": w, "h": h},
        "targets": [target(expr, instant=True)],
        "fieldConfig": {"defaults": {"unit": unit, "decimals": decimals, "color": {"mode": "thresholds"},
                                     "thresholds": thresholds or {"mode": "absolute", "steps": [{"color": "blue", "value": None}]}}, "overrides": []},
        "options": {"reduceOptions": {"calcs": ["lastNotNull"]}, "colorMode": "value", "graphMode": "none", "textMode": "value"},
    }


def bargauge(title, expr, legend, x, y, w=12, h=10, unit="short", decimals=0):
    return {
        "id": pid(), "type": "bargauge", "title": title, "datasource": DS, "gridPos": {"x": x, "y": y, "w": w, "h": h},
        "targets": [target(expr, legend, instant=True)],
        "fieldConfig": {"defaults": {"unit": unit, "decimals": decimals, "color": {"mode": "continuous-BlYlRd"}, "min": 0}, "overrides": []},
        "options": {"orientation": "horizontal", "displayMode": "gradient", "showUnfilled": True, "valueMode": "color",
                    "reduceOptions": {"calcs": ["lastNotNull"]}, "namePlacement": "left", "sizing": "auto"},
    }


def table(title, queries, x, y, w=24, h=12, organize=None, sort=None):
    t = {
        "id": pid(), "type": "table", "title": title, "datasource": DS, "gridPos": {"x": x, "y": y, "w": w, "h": h},
        "targets": [target(e, fmt="table", instant=True, ref=chr(65 + i)) for i, e in enumerate(queries)],
        "transformations": [{"id": "merge", "options": {}}],
        "fieldConfig": {"defaults": {"custom": {"align": "auto", "cellOptions": {"type": "auto"}}}, "overrides": []},
        "options": {"showHeader": True, "cellHeight": "sm", "sortBy": sort or []},
    }
    if organize:
        t["transformations"].append({"id": "organize", "options": organize})
    return t


def timeseries(title, queries, x, y, w=12, h=9, unit="short"):
    return {
        "id": pid(), "type": "timeseries", "title": title, "datasource": DS, "gridPos": {"x": x, "y": y, "w": w, "h": h},
        "targets": [target(e, l, ref=chr(65 + i)) for i, (e, l) in enumerate(queries)],
        "fieldConfig": {"defaults": {"unit": unit, "custom": {"lineWidth": 2, "fillOpacity": 8, "showPoints": "never"}}, "overrides": []},
        "options": {"legend": {"displayMode": "list", "placement": "bottom"}, "tooltip": {"mode": "multi"}},
    }


def text(content, x, y, w=24, h=3):
    return {"id": pid(), "type": "text", "title": "", "gridPos": {"x": x, "y": y, "w": w, "h": h}, "options": {"mode": "markdown", "content": content}}


def dashboard(uid, title, panels, variables=None):
    return {
        "uid": uid, "title": title, "tags": ["endpointlens"], "timezone": "browser", "schemaVersion": 39, "version": 1,
        "refresh": "10s", "time": {"from": "now-30m", "to": "now"}, "panels": panels,
        "templating": {"list": variables or []},
        "links": [{"type": "dashboards", "tags": ["endpointlens"], "asDropdown": False, "title": "EndpointLens", "includeVars": False}],
    }


APP = 'endpointlens_app_metric{{metric="{}"}}'
EP = 'max by (endpoint) (endpointlens_endpoint_metric{{metric="{}"}})'
REQ_RATE = 'sum by (endpoint) (rate(endpointlens_http_request_duration_seconds_count[5m]))'
P95 = 'histogram_quantile(0.95, sum by (le, endpoint) (rate(endpointlens_http_request_duration_seconds_bucket[5m])))'
ERR = 'sum by (endpoint) (rate(endpointlens_http_request_duration_seconds_count{status_class="5xx"}[5m])) / ' + REQ_RATE

pct_thr = {"mode": "absolute", "steps": [{"color": "green", "value": None}, {"color": "orange", "value": 10}, {"color": "red", "value": 25}]}

_id = 0
overview = dashboard("endpointlens-overview", "EndpointLens · Visão geral do app", [
    text("**EndpointLens** · qualidade do código executado por cada endpoint da API. Métricas estáticas vêm do `endpointlens analyze`; latência e erros, do interceptor em execução.", 0, 0, h=2),
    stat("Endpoints", APP.format("endpoints"), 0, 2), stat("Linhas lógicas", APP.format("lloc"), 4, 2),
    stat("Funções", APP.format("units"), 8, 2), stat("Módulos", APP.format("modules"), 12, 2),
    stat("Smells", APP.format("smells"), 16, 2), stat("CC total", APP.format("ccTotal"), 20, 2),
    stat("Gini da complexidade", APP.format("giniCcTotal"), 0, 6, decimals=2),
    stat("Endpoints com 80% da CC", f'100 * {APP.format("shareOfEndpointsWith80pctCc")}', 4, 6, unit="percent", decimals=0),
    stat("Endpoints acima do limite de CC", APP.format("pctEndpointsCcTotal"), 8, 6, unit="percent", decimals=1, thresholds=pct_thr),
    stat("Duplicação", APP.format("duplicationPct"), 12, 6, unit="percent", decimals=1, thresholds=pct_thr),
    stat("any por 1.000 LLOC", APP.format("anyPerKLloc"), 16, 6, decimals=1),
    stat("Ciclos entre módulos", APP.format("moduleCycles"), 20, 6),
    bargauge("Smells por 1.000 linhas lógicas", "endpointlens_app_smell_density > 0", "{{smell}}", 0, 10),
    bargauge("Endpoints mais complexos (CC total)", f'topk(15, {EP.format("ccTotal")})', "{{endpoint}}", 12, 10),
    bargauge("Mais requisições (req/s)", f"topk(10, {REQ_RATE})", "{{endpoint}}", 0, 20, unit="reqps", decimals=2),
    bargauge("Maior latência p95", f"topk(10, {P95})", "{{endpoint}}", 12, 20, unit="s", decimals=3),
])

_id = 0
endpoint_var = {"name": "endpoint", "label": "Endpoint", "type": "query", "datasource": DS, "refresh": 1, "includeAll": True, "multi": True,
                "query": {"query": "label_values(endpointlens_endpoint_metric, endpoint)", "refId": "v"}, "current": {"text": "All", "value": "$__all"}}
F = 'endpoint=~"$endpoint"'
endpoints = dashboard("endpointlens-endpoints", "EndpointLens · Endpoints", [
    table("Endpoints: qualidade estática e comportamento em execução", [
        f'max by (endpoint) (endpointlens_endpoint_metric{{metric="ccTotal",{F}}})', f'max by (endpoint) (endpointlens_endpoint_metric{{metric="cognitiveTotal",{F}}})',
        f'max by (endpoint) (endpointlens_endpoint_metric{{metric="smells",{F}}})', f'max by (endpoint) (endpointlens_endpoint_metric{{metric="lloc",{F}}})',
        f'max by (endpoint) (endpointlens_endpoint_metric{{metric="cboMax",{F}}})', f'max by (endpoint) (endpointlens_endpoint_metric{{metric="dbCalls",{F}}})',
        REQ_RATE, P95, ERR,
    ], 0, 0, h=14, organize={"excludeByName": {"Time": True, "__name__": True, "instance": True, "job": True, "metric": True},
                              "renameByName": {"Value #A": "CC total", "Value #B": "Cognitiva", "Value #C": "Smells", "Value #D": "LLOC",
                                               "Value #E": "CBO máx", "Value #F": "Acessos ao banco", "Value #G": "req/s", "Value #H": "p95 (s)", "Value #I": "taxa de erro"}},
          sort=[{"displayName": "CC total", "desc": True}]),
    bargauge("Matriz de risco: complexidade × tráfego (CC total × req/s)",
             f'topk(10, {EP.format("ccTotal")} * on(endpoint) {REQ_RATE})', "{{endpoint}}", 0, 14, decimals=1),
    bargauge("Complexidade × taxa de erro", f'topk(10, {EP.format("ccTotal")} * on(endpoint) ({ERR}))', "{{endpoint}}", 12, 14, decimals=2),
    timeseries("Latência p95 por endpoint", [(f'histogram_quantile(0.95, sum by (le, endpoint) (rate(endpointlens_http_request_duration_seconds_bucket{{{F}}}[5m])))', "{{endpoint}}")], 0, 24, unit="s"),
    timeseries("Requisições por endpoint", [(f'sum by (endpoint) (rate(endpointlens_http_request_duration_seconds_count{{{F}}}[5m]))', "{{endpoint}}")], 12, 24, unit="reqps"),
    bargauge("Smells por endpoint", f'sum by (endpoint) (endpointlens_endpoint_smells{{{F}}})', "{{endpoint}}", 0, 33, w=24, h=10),
], variables=[endpoint_var])

_id = 0
modules = dashboard("endpointlens-modules", "EndpointLens · Módulos NestJS", [
    table("Acoplamento dos módulos (Robert Martin)", [
        'max by (module) (endpointlens_module_metric{metric="ca"})', 'max by (module) (endpointlens_module_metric{metric="ce"})', 'max by (module) (endpointlens_module_metric{metric="instability"})',
        'max by (module) (endpointlens_module_metric{metric="abstractness"})', 'max by (module) (endpointlens_module_metric{metric="distance"})',
    ], 0, 0, h=12, organize={"excludeByName": {"Time": True, "__name__": True, "instance": True, "job": True, "metric": True},
                              "renameByName": {"Value #A": "Ca (aferente)", "Value #B": "Ce (eferente)", "Value #C": "Instabilidade",
                                               "Value #D": "Abstração", "Value #E": "Distância da sequência principal"}},
          sort=[{"displayName": "Distância da sequência principal", "desc": True}]),
    bargauge("Instabilidade por módulo (Ce / (Ca + Ce))", 'max by (module) (endpointlens_module_metric{metric="instability"})', "{{module}}", 0, 12, decimals=2),
    bargauge("Distância da sequência principal", 'max by (module) (endpointlens_module_metric{metric="distance"})', "{{module}}", 12, 12, decimals=2),
])

_id = 0
evolution = dashboard("endpointlens-evolution", "EndpointLens · Evolução", [
    text("Cada deploy publica as métricas estáticas da versão nova. Use um período longo (por exemplo, 90 dias) para ver a tendência.", 0, 0, h=2),
    timeseries("Tamanho e complexidade do app", [(APP.format("lloc"), "linhas lógicas"), (APP.format("ccTotal"), "CC total"), (APP.format("cognitiveTotal"), "cognitiva total")], 0, 2),
    timeseries("Smells e concentração", [(APP.format("smells"), "smells"), (f'100 * {APP.format("giniCcTotal")}', "Gini da CC (×100)"), (APP.format("pctEndpointsCcTotal"), "% endpoints acima do limite")], 12, 2),
    timeseries("Smells por tipo (por 1.000 LLOC)", [("endpointlens_app_smell_density > 0", "{{smell}}")], 0, 11, w=24),
    timeseries("CC total dos 10 endpoints mais complexos", [(f'topk(10, {EP.format("ccTotal")})', "{{endpoint}}")], 0, 20, w=24),
])

OUT.mkdir(exist_ok=True)
for name, d in [("endpointlens-visao-geral", overview), ("endpointlens-endpoints", endpoints), ("endpointlens-modulos", modules), ("endpointlens-evolucao", evolution)]:
    (OUT / f"{name}.json").write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding="utf8")
    print("gerado", name, len(d["panels"]), "painéis")
