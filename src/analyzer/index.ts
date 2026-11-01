import { DEFAULT_THRESHOLDS, AppInfo, ClassInfo, EndpointInfo, FileInfo, GitFileStats, ModuleInfo, Report, SmellInstance, Summary, Thresholds, UnitInfo } from '../types';
import { buildCallGraph } from './callgraph';
import { computeClasses, computeModules } from './classes';
import { LoadOptions, loadContext } from './context';
import { discoverRoutes, readGlobalConfig, Route } from './routes';
import { ALL_SMELLS, detectSmells, unitsWithSmell } from './smells';
import { fileCycles, fileInfos, findDuplication, gitStats, moduleCycles } from './structure';
import { UnitIndex, collectUnits } from './units';
import { gini, max, mean, min, quantile, round, sum } from './util';

export { gini } from './util';
export { ownerClass } from './units';

export interface AnalyzeOptions extends LoadOptions {
  git?: boolean;
  thresholds?: Partial<Thresholds>;
}

export const VERSION = '0.2.0';

interface Reach {
  seen: Set<string>;
  depth: number;
}

function reachFrom(route: Route, idx: UnitIndex): Reach {
  const start = [route.handler, ...route.enhancerMethods].map((n) => idx.nodeToId.get(n)).filter(Boolean) as string[];
  const seen = new Set(start);
  const depth = new Map(start.map((id) => [id, 0]));
  const queue = [...start];
  while (queue.length) {
    const current = queue.shift()!;
    for (const callee of idx.units.get(current)?.calls ?? []) {
      if (seen.has(callee)) continue;
      seen.add(callee);
      depth.set(callee, depth.get(current)! + 1);
      queue.push(callee);
    }
  }
  return { seen, depth: max([...depth.values()]) };
}

function percentAbove(xs: number[], limit: number): number {
  return xs.length ? xs.filter((x) => x > limit).length / xs.length : 0;
}

function shareOfEndpointsWith80Percent(xs: number[]): number {
  const sorted = [...xs].sort((a, b) => b - a);
  const total = sum(sorted);
  if (!total) return 0;
  let accumulated = 0;
  for (let i = 0; i < sorted.length; i++) {
    accumulated += sorted[i];
    if (accumulated >= 0.8 * total) return (i + 1) / sorted.length;
  }
  return 1;
}

function percentileRank(xs: number[], x: number): number {
  if (!xs.length) return 0;
  const below = xs.filter((v) => v < x).length;
  const equal = xs.filter((v) => v === x).length;
  return (below + 0.5 * equal) / xs.length;
}

interface EndpointContext {
  idx: UnitIndex;
  smells: SmellInstance[];
  smellsByEntity: Map<string, Map<string, number>>;
  classByKey: Map<string, ClassInfo>;
  moduleByName: Map<string, ModuleInfo>;
  fileByName: Map<string, FileInfo>;
  filesInCycle: Set<string>;
  usage: Map<string, number>;
}

function buildEndpoint(route: Route, reach: Reach, c: EndpointContext): EndpointInfo {
  const ids = [...reach.seen];
  const units = ids.map((id) => c.idx.units.get(id)!);
  const m = units.map((u) => u.metrics);
  const files = [...new Set(units.map((u) => u.file))];
  const classes = [...new Set(units.map((u) => u.className && c.classByKey.get(`${u.file}::${u.className}`)).filter(Boolean))] as ClassInfo[];
  const modules = [...new Set(classes.map((cls) => cls.module).filter(Boolean))].map((name) => c.moduleByName.get(name!)!).filter(Boolean);
  const handlerId = c.idx.nodeToId.get(route.handler)!;
  const id = `${route.method} ${route.path}`;

  const smellCount: Record<string, number> = Object.fromEntries(ALL_SMELLS.map((s) => [s, 0]));
  const addSmellsOf = (entity: string) => {
    for (const [smell, n] of c.smellsByEntity.get(entity) ?? []) smellCount[smell] += n;
  };
  ids.forEach(addSmellsOf);
  classes.forEach((cls) => addSmellsOf(cls.id));
  addSmellsOf(id);
  for (const s of c.smells) if (s.smell === 'ForwardRef' && files.includes(s.file)) smellCount.ForwardRef++;
  if (files.some((f) => c.filesInCycle.has(f))) smellCount.CyclicDependency = 1;

  const lloc = sum(m.map((x) => x.lloc));
  const loc = sum(m.map((x) => x.loc));
  const duplicatedLines = sum(m.map((x) => x.duplicatedLines));
  const totalSmells = sum(Object.values(smellCount));

  const metrics: Record<string, number> = {
    units: ids.length,
    files: files.length,
    depth: reach.depth,
    providers: classes.filter((cls) => cls.kind === 'provider').length,
    modules: modules.length,
    loc,
    lloc,
    paramsMax: max(m.map((x) => x.params)),
    ccTotal: sum(m.map((x) => x.cc)),
    ccMax: max(m.map((x) => x.cc)),
    ccMean: round(mean(m.map((x) => x.cc))),
    ccHandler: c.idx.units.get(handlerId)?.metrics.cc ?? 0,
    cognitiveTotal: sum(m.map((x) => x.cognitive)),
    cognitiveMax: max(m.map((x) => x.cognitive)),
    nestingMax: max(m.map((x) => x.maxNesting)),
    halsteadVolume: round(sum(m.map((x) => x.halsteadVolume))),
    halsteadEffort: round(sum(m.map((x) => x.halsteadEffort))),
    halsteadDifficultyMax: round(max(m.map((x) => x.halsteadDifficulty))),
    halsteadBugs: round(sum(m.map((x) => x.halsteadBugs)), 3),
    miMin: round(min(m.map((x) => x.mi))),
    miMean: round(mean(m.map((x) => x.mi))),
    wmcMax: max(classes.map((cls) => cls.metrics.wmc)),
    cboMax: max(classes.map((cls) => cls.metrics.cbo)),
    cboMean: round(mean(classes.map((cls) => cls.metrics.cbo))),
    rfcMax: max(classes.map((cls) => cls.metrics.rfc)),
    lcomMax: round(max(classes.map((cls) => cls.metrics.lcom))),
    tccMin: round(classes.length ? min(classes.map((cls) => cls.metrics.tcc)) : 1),
    ditMax: max(classes.map((cls) => cls.metrics.dit)),
    fanOut: sum(units.map((u) => u.calls.length)),
    injectedDeps: sum(classes.map((cls) => cls.metrics.injections)),
    moduleInstabilityMax: round(max(modules.map((x) => x.instability))),
    moduleDistanceMax: round(max(modules.map((x) => x.distance))),
    duplicatedLines,
    duplicationPct: round((100 * duplicatedLines) / Math.max(1, loc)),
    anyCount: sum(m.map((x) => x.anyCount)),
    castCount: sum(m.map((x) => x.castCount)),
    nonNullCount: sum(m.map((x) => x.nonNull)),
    tsIgnoreCount: sum(m.map((x) => x.tsIgnore)),
    emptyCatch: sum(m.map((x) => x.emptyCatch)),
    genericThrow: sum(m.map((x) => x.genericThrow)),
    dbCalls: sum(m.map((x) => x.dbCalls)),
    dbCallsInLoop: sum(m.map((x) => x.dbCallsInLoop)),
    sharing: round(ids.filter((u) => (c.usage.get(u) ?? 0) > 1).length / Math.max(1, ids.length)),
    guards: route.enhancers.guards.length,
    pipes: route.enhancers.pipes.length,
    interceptors: route.enhancers.interceptors.length,
    filters: route.enhancers.filters.length,
    smells: totalSmells,
    smellDensity: round((100 * totalSmells) / Math.max(1, lloc)),
  };

  const git = files.map((f) => c.fileByName.get(f)?.git).filter(Boolean) as GitFileStats[];
  if (git.length) {
    metrics.churn90 = sum(git.map((x) => x.churn90));
    metrics.churn180 = sum(git.map((x) => x.churn180));
    metrics.commits180 = sum(git.map((x) => x.commits180));
    metrics.authorsMax = max(git.map((x) => x.authors));
    metrics.ageDaysMean = round(mean(git.map((x) => x.ageDays)));
    metrics.daysSinceChangeMin = min(git.map((x) => x.daysSinceChange));
  }

  return {
    id,
    method: route.method,
    path: route.path,
    controller: route.controller.getName() ?? '',
    handler: handlerId,
    units: ids,
    files,
    enhancers: route.enhancers,
    metrics,
    smells: smellCount,
  };
}

function distributionOf(endpoints: EndpointInfo[]): Summary {
  const distribution: Summary = {};
  const keys = endpoints[0] ? Object.keys(endpoints[0].metrics) : [];
  for (const key of keys) {
    const xs = endpoints.map((e) => e.metrics[key]);
    distribution[key] = { median: round(quantile(xs, 0.5)), p90: round(quantile(xs, 0.9)), max: round(max(xs)), mean: round(mean(xs)) };
  }
  return distribution;
}

function hotspotsOf(files: FileInfo[], units: UnitInfo[]): AppInfo['hotspots'] {
  const changed = files
    .filter((f) => f.git)
    .map((f) => ({ file: f.file, churn180: f.git!.churn180, cc: sum(units.filter((u) => u.file === f.file).map((u) => u.metrics.cc)) }))
    .filter((h) => h.churn180 > 0);
  const churns = changed.map((h) => h.churn180);
  const ccs = changed.map((h) => h.cc);
  return changed
    .map((h) => ({ ...h, score: round(percentileRank(churns, h.churn180) * percentileRank(ccs, h.cc), 3) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 20);
}

export function analyze(root: string, opts: AnalyzeOptions = {}): Report {
  const t: Thresholds = { ...DEFAULT_THRESHOLDS, ...opts.thresholds };
  const ctx = loadContext(root, opts);
  const duplication = findDuplication(ctx, t.duplicationTokens);
  const idx = collectUnits(ctx, duplication);
  const graph = buildCallGraph(ctx, idx);
  const routes = discoverRoutes(ctx, readGlobalConfig(ctx));
  const { modules, moduleOfFile } = computeModules(ctx);
  const classes = computeClasses(ctx, idx, moduleOfFile);
  const files = fileInfos(ctx, duplication);

  const git = opts.git ? gitStats(ctx) : undefined;
  if (git) for (const f of files) f.git = git.get(f.file);

  const fCycles = fileCycles(ctx);
  const mCycles = moduleCycles(modules);
  const smells = detectSmells({ ctx, idx, routes, classes, modules, fileCycles: fCycles, t });

  const reaches = routes.map((r) => reachFrom(r, idx));
  const usage = new Map<string, number>();
  for (const r of reaches) for (const id of r.seen) usage.set(id, (usage.get(id) ?? 0) + 1);

  const endpointContext: EndpointContext = {
    idx,
    smells,
    smellsByEntity: unitsWithSmell(smells),
    classByKey: new Map(classes.map((c) => [`${c.file}::${c.name}`, c])),
    moduleByName: new Map(modules.map((m) => [m.name, m])),
    fileByName: new Map(files.map((f) => [f.file, f])),
    filesInCycle: new Set(fCycles.flat()),
    usage,
  };
  const endpoints = routes.map((r, i) => buildEndpoint(r, reaches[i], endpointContext));

  const units = [...idx.units.values()];
  const totalLloc = sum(files.map((f) => f.lloc));
  const totalLoc = sum(files.map((f) => f.loc));
  const perKLloc = (n: number) => round((1000 * n) / Math.max(1, totalLloc));

  const smellTotals: Record<string, number> = Object.fromEntries(ALL_SMELLS.map((s) => [s, 0]));
  for (const s of smells) smellTotals[s.smell]++;

  const app: AppInfo = {
    totals: {
      files: files.length,
      loc: totalLoc,
      lloc: totalLloc,
      endpoints: endpoints.length,
      controllers: classes.filter((c) => c.kind === 'controller').length,
      providers: classes.filter((c) => c.kind === 'provider').length,
      modules: modules.length,
      classes: classes.length,
      units: units.length,
      smells: smells.length,
      ccTotal: sum(units.map((u) => u.metrics.cc)),
      cognitiveTotal: sum(units.map((u) => u.metrics.cognitive)),
    },
    endpointDistribution: distributionOf(endpoints),
    concentration: {
      giniCcTotal: round(gini(endpoints.map((e) => e.metrics.ccTotal)), 3),
      giniCognitiveTotal: round(gini(endpoints.map((e) => e.metrics.cognitiveTotal)), 3),
      giniSmells: round(gini(endpoints.map((e) => e.metrics.smells)), 3),
      giniLloc: round(gini(endpoints.map((e) => e.metrics.lloc)), 3),
      shareOfEndpointsWith80pctCc: round(shareOfEndpointsWith80Percent(endpoints.map((e) => e.metrics.ccTotal)), 3),
    },
    aboveThresholds: {
      pctEndpointsCcTotal: round(100 * percentAbove(endpoints.map((e) => e.metrics.ccTotal), t.endpointCcTotal)),
      pctEndpointsCognitiveTotal: round(100 * percentAbove(endpoints.map((e) => e.metrics.cognitiveTotal), t.endpointCognitiveTotal)),
      pctEndpointsSmells: round(100 * percentAbove(endpoints.map((e) => e.metrics.smells), t.endpointSmells)),
      pctUnitsComplex: round(100 * percentAbove(units.map((u) => u.metrics.cc), t.complexMethodCc)),
    },
    smellDensityPerKLloc: Object.fromEntries(Object.entries(smellTotals).map(([smell, n]) => [smell, perKLloc(n)])),
    hygiene: {
      duplicationPct: round((100 * sum(files.map((f) => f.duplicatedLines))) / Math.max(1, totalLoc)),
      anyPerKLloc: perKLloc(sum(units.map((u) => u.metrics.anyCount))),
      castsPerKLloc: perKLloc(sum(units.map((u) => u.metrics.castCount))),
      commentRatio: round(sum(files.map((f) => f.commentLines)) / Math.max(1, totalLoc), 3),
      fileCycles: fCycles.length,
      moduleCycles: mCycles.length,
      resolutionCoverage: graph.stats.coverage,
    },
    cycles: { files: fCycles, modules: mCycles },
    hotspots: git ? hotspotsOf(files, units) : [],
  };

  return {
    tool: { name: 'endpointlens', version: VERSION },
    generatedAt: new Date().toISOString(),
    root: ctx.root,
    thresholds: t,
    resolution: graph.stats,
    app,
    endpoints,
    units,
    classes,
    modules,
    files,
    smells,
  };
}
