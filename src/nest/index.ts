import fs from 'node:fs';
import path from 'node:path';
import type { CallHandler, ExecutionContext, INestApplication, NestInterceptor } from '@nestjs/common';
import type { Observable } from 'rxjs';
import type { Report } from '../types';

const { tap } = require('rxjs') as typeof import('rxjs');

export interface EndpointLensOptions {
  report?: string;
  metricsPath?: string | false;
  registry?: any;
  runtime?: boolean;
}

const UI_FILE = path.join(__dirname, '..', '..', 'ui', 'quality.html');
const LATENCY_WINDOW = 1024;
const LATENCY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const STATUS_CLASS = ['0xx', '1xx', '2xx', '3xx', '4xx', '5xx'];
const MODULE_METRICS = ['ca', 'ce', 'instability', 'abstractness', 'distance'] as const;
const EXPORTED_ENDPOINT_METRICS = [
  'ccTotal', 'ccMax', 'cognitiveTotal', 'cognitiveMax', 'lloc', 'units', 'files', 'depth', 'nestingMax',
  'halsteadVolume', 'miMin', 'cboMax', 'rfcMax', 'lcomMax', 'tccMin', 'fanOut', 'injectedDeps',
  'moduleInstabilityMax', 'duplicationPct', 'anyCount', 'dbCalls', 'dbCallsInLoop', 'sharing', 'smells', 'smellDensity',
];

function loadPromClient(): any {
  try {
    return require('prom-client');
  } catch {
    return undefined;
  }
}

function loadReport(file: string): Report | undefined {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
}

function exportStaticMetrics(prom: any, registry: any, report: Report | undefined) {
  const gauge = (name: string, help: string, labelNames: string[]) =>
    registry.getSingleMetric(name) ?? new prom.Gauge({ name, help, labelNames, registers: [registry] });

  const endpointMetric = gauge('endpointlens_endpoint_metric', 'Métrica estática de qualidade do código executado pelo endpoint', ['endpoint', 'metric']);
  const endpointSmells = gauge('endpointlens_endpoint_smells', 'Code smells no código executado pelo endpoint', ['endpoint', 'smell']);
  const appMetric = gauge('endpointlens_app_metric', 'Métrica global de qualidade da aplicação', ['metric']);
  const smellDensity = gauge('endpointlens_app_smell_density', 'Smells por 1.000 linhas lógicas', ['smell']);
  const moduleMetric = gauge('endpointlens_module_metric', 'Métricas de acoplamento dos módulos NestJS', ['module', 'metric']);
  if (!report) return;

  for (const e of report.endpoints) {
    for (const metric of EXPORTED_ENDPOINT_METRICS) {
      if (e.metrics[metric] !== undefined) endpointMetric.set({ endpoint: e.id, metric }, e.metrics[metric]);
    }
    for (const [smell, count] of Object.entries(e.smells)) {
      if (count) endpointSmells.set({ endpoint: e.id, smell }, count);
    }
  }

  const app = { ...report.app.totals, ...report.app.concentration, ...report.app.aboveThresholds, ...report.app.hygiene };
  for (const [metric, value] of Object.entries(app)) appMetric.set({ metric }, value);
  for (const [smell, value] of Object.entries(report.app.smellDensityPerKLloc)) smellDensity.set({ smell }, value);
  for (const m of report.modules) {
    for (const metric of MODULE_METRICS) moduleMetric.set({ module: m.name, metric }, m[metric]);
  }
}

function registerRuntimeMetrics(prom: any, registry: any, stats: RuntimeStats) {
  stats.histogram = registry.getSingleMetric('endpointlens_http_request_duration_seconds') ?? new prom.Histogram({
    name: 'endpointlens_http_request_duration_seconds',
    help: 'Latência por endpoint',
    labelNames: ['endpoint', 'status_class'],
    buckets: LATENCY_BUCKETS,
    registers: [registry],
  });
  stats.errors = registry.getSingleMetric('endpointlens_http_exceptions_total') ?? new prom.Counter({
    name: 'endpointlens_http_exceptions_total',
    help: 'Exceções por endpoint',
    labelNames: ['endpoint'],
    registers: [registry],
  });
}

export class EndpointLensModule {
  static setup(routePath: string, app: INestApplication, options: EndpointLensOptions = {}) {
    const reportFile = path.resolve(options.report ?? 'quality-report.json');
    const report = loadReport(reportFile);
    const http = app.getHttpAdapter();
    const base = '/' + routePath.replace(/^\/+|\/+$/g, '');
    const html = fs.readFileSync(UI_FILE, 'utf8');
    const measureRuntime = options.runtime !== false;

    const prom = loadPromClient();
    const registry = options.registry ?? prom?.register;
    const runtime = new RuntimeStats();
    if (prom && registry) {
      exportStaticMetrics(prom, registry, report);
      if (measureRuntime) registerRuntimeMetrics(prom, registry, runtime);
    }

    if (measureRuntime) {
      const endpointByHandler = new Map<string, string>();
      for (const e of report?.endpoints ?? []) endpointByHandler.set(e.handler.split('::').pop()!, e.id);
      app.useGlobalInterceptors(new EndpointLensInterceptor(endpointByHandler, runtime));
    }

    const sendJson = (res: any, body: unknown, status = 200) => {
      http.setHeader(res, 'Content-Type', 'application/json');
      http.reply(res, JSON.stringify(body), status);
    };

    http.get(base, (_req: any, res: any) => {
      http.setHeader(res, 'Content-Type', 'text/html; charset=utf-8');
      http.reply(res, html, 200);
    });
    http.get(`${base}/report.json`, (_req: any, res: any) => {
      if (report) sendJson(res, report);
      else sendJson(res, { error: `relatório não encontrado: ${reportFile}` }, 404);
    });
    http.get(`${base}/runtime.json`, (_req: any, res: any) => sendJson(res, runtime.snapshot()));

    if (options.metricsPath !== false && registry) {
      http.get(options.metricsPath ?? '/metrics', async (_req: any, res: any) => {
        http.setHeader(res, 'Content-Type', registry.contentType);
        http.reply(res, await registry.metrics(), 200);
      });
    }
  }
}

interface EndpointSamples {
  count: number;
  errors: number;
  latencies: Float64Array;
  filled: number;
  next: number;
}

export class RuntimeStats {
  histogram?: any;
  errors?: any;
  private readonly samples = new Map<string, EndpointSamples>();

  record(endpoint: string, seconds: number, status: number) {
    let s = this.samples.get(endpoint);
    if (!s) {
      s = { count: 0, errors: 0, latencies: new Float64Array(LATENCY_WINDOW), filled: 0, next: 0 };
      this.samples.set(endpoint, s);
    }
    s.count++;
    if (status >= 500) s.errors++;
    s.latencies[s.next] = seconds;
    s.next = (s.next + 1) % LATENCY_WINDOW;
    if (s.filled < LATENCY_WINDOW) s.filled++;

    const statusClass = STATUS_CLASS[Math.floor(status / 100)] ?? `${Math.floor(status / 100)}xx`;
    this.histogram?.observe({ endpoint, status_class: statusClass }, seconds);
    if (status >= 500) this.errors?.inc({ endpoint });
  }

  snapshot() {
    const out: Record<string, { requests: number; errorRate: number; p50: number; p95: number }> = {};
    for (const [endpoint, s] of this.samples) {
      const sorted = Array.from(s.latencies.subarray(0, s.filled)).sort((a, b) => a - b);
      const quantile = (p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0);
      out[endpoint] = { requests: s.count, errorRate: s.count ? s.errors / s.count : 0, p50: quantile(0.5), p95: quantile(0.95) };
    }
    return out;
  }
}

export class EndpointLensInterceptor implements NestInterceptor {
  private readonly names = new WeakMap<Function, string>();

  constructor(private readonly endpointByHandler: Map<string, string>, private readonly stats: RuntimeStats) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.getType() !== 'http') return next.handle();
    const http = context.switchToHttp();
    const req = http.getRequest();
    const res = http.getResponse();
    const endpoint = this.endpointName(context, req);
    const started = process.hrtime.bigint();
    const done = (status: number) => this.stats.record(endpoint, Number(process.hrtime.bigint() - started) / 1e9, status);

    return next.handle().pipe(tap({
      complete: () => done(res.statusCode ?? 200),
      error: (err: any) => done(typeof err?.getStatus === 'function' ? err.getStatus() : 500),
    }));
  }

  private endpointName(context: ExecutionContext, req: any): string {
    const handler = context.getHandler();
    let name = this.names.get(handler);
    if (!name) {
      const key = `${context.getClass().name}.${handler.name}`;
      name = this.endpointByHandler.get(key) ?? `${req.method} ${req.route?.path ?? req.routeOptions?.url ?? req.url}`;
      this.names.set(handler, name);
    }
    return name;
  }
}
