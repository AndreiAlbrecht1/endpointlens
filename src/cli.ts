#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { analyze } from './analyzer';
import { Report } from './types';

const HELP = `endpointlens — qualidade de código por endpoint para APIs NestJS

Uso:
  endpointlens analyze [--project <dir>] [--tsconfig <arquivo>] [--out <arquivo>] [--git] [--summary]
  endpointlens ui      [--report <arquivo>] [--port <n>]
  endpointlens check   [--report <arquivo>] [--max-endpoint-cc <n>] [--max-endpoint-cognitive <n>]
                       [--max-endpoint-smells <n>] [--fail-on <Smell,Smell>]

analyze  analisa o projeto (sem executá-lo) e grava o relatório JSON (padrão: quality-report.json)
ui       abre a página /quality com o relatório, sem precisar subir a API
check    falha (código de saída 1) se algum endpoint passar dos limites; para uso em CI
`;

type Options = Record<string, string | boolean>;

const CHECK_LIMITS: [flag: string, metric: string][] = [
  ['max-endpoint-cc', 'ccTotal'],
  ['max-endpoint-cognitive', 'cognitiveTotal'],
  ['max-endpoint-smells', 'smells'],
];

function parseOptions(argv: string[]): Options {
  const options: Options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      options[arg.slice(2)] = true;
    } else {
      options[arg.slice(2)] = next;
      i++;
    }
  }
  return options;
}

const option = (options: Options, name: string, fallback: string) => String(options[name] ?? fallback);
const readReport = (file: string): Report => JSON.parse(fs.readFileSync(file, 'utf8'));

function runAnalyze(options: Options) {
  const project = path.resolve(option(options, 'project', '.'));
  const out = path.resolve(option(options, 'out', 'quality-report.json'));
  const started = Date.now();
  const report = analyze(project, { tsconfig: options.tsconfig ? String(options.tsconfig) : undefined, git: !!options.git });
  fs.writeFileSync(out, JSON.stringify(report));

  const totals = report.app.totals;
  const coverage = (report.resolution.coverage * 100).toFixed(1);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`endpointlens: ${totals.endpoints} endpoints, ${totals.units} funções, ${totals.smells} smells, cobertura do grafo ${coverage}% (${seconds} s) → ${out}`);
  if (options.summary) printSummary(report);
}

function runUi(options: Options) {
  const reportFile = path.resolve(option(options, 'report', 'quality-report.json'));
  const html = fs.readFileSync(path.join(__dirname, '..', 'ui', 'quality.html'), 'utf8');
  const port = Number(options.port ?? 4000);

  http.createServer((req, res) => {
    const url = (req.url ?? '/').split('?')[0];
    if (url === '/quality/report.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      fs.createReadStream(reportFile).pipe(res);
    } else if (url === '/quality/runtime.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    } else if (url === '/quality' || url === '/quality/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    } else {
      res.writeHead(302, { Location: '/quality' });
      res.end();
    }
  }).listen(port, () => console.log(`endpointlens: http://localhost:${port}/quality`));
}

function runCheck(options: Options) {
  const report = readReport(path.resolve(option(options, 'report', 'quality-report.json')));
  const failOn = option(options, 'fail-on', '').split(',').filter(Boolean);
  const problems: string[] = [];

  for (const endpoint of report.endpoints) {
    for (const [flag, metric] of CHECK_LIMITS) {
      if (options[flag] === undefined) continue;
      const value = endpoint.metrics[metric];
      if (value > Number(options[flag])) problems.push(`${endpoint.id}: ${metric} = ${value} (limite ${options[flag]})`);
    }
    for (const smell of failOn) {
      const count = endpoint.smells[smell] ?? 0;
      if (count > 0) problems.push(`${endpoint.id}: ${smell} (${count})`);
    }
  }

  if (problems.length) {
    console.error(`endpointlens check: ${problems.length} problema(s)\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  console.log('endpointlens check: nenhum endpoint acima dos limites');
}

function printSummary(report: Report) {
  const mostComplex = [...report.endpoints].sort((a, b) => b.metrics.ccTotal - a.metrics.ccTotal).slice(0, 15);
  console.log('\nEndpoints mais complexos:');
  console.log('  CC total  Cognitiva  Smells  Arquivos  Endpoint');
  for (const e of mostComplex) {
    const cells = [
      String(e.metrics.ccTotal).padStart(8),
      String(e.metrics.cognitiveTotal).padStart(9),
      String(e.metrics.smells).padStart(6),
      String(e.metrics.files).padStart(8),
    ];
    console.log(`  ${cells.join('  ')}  ${e.id}`);
  }
  console.log('\nConcentração:', report.app.concentration);
  const presentSmells = Object.entries(report.app.smellDensityPerKLloc).filter(([, density]) => density > 0);
  console.log('Smells por 1.000 LLOC:', Object.fromEntries(presentSmells));
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const options = parseOptions(rest);

  switch (command) {
    case undefined:
    case 'help':
    case '--help':
      process.stdout.write(HELP);
      return;
    case 'analyze':
      return runAnalyze(options);
    case 'ui':
      return runUi(options);
    case 'check':
      return runCheck(options);
    default:
      process.stderr.write(HELP);
      process.exit(2);
  }
}

main();
