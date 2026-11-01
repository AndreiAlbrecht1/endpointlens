export interface UnitMetrics {
  loc: number;
  lloc: number;
  cc: number;
  cognitive: number;
  maxNesting: number;
  params: number;
  halsteadVocabulary: number;
  halsteadLength: number;
  halsteadVolume: number;
  halsteadDifficulty: number;
  halsteadEffort: number;
  halsteadBugs: number;
  mi: number;
  anyCount: number;
  castCount: number;
  doubleCast: number;
  nonNull: number;
  tsIgnore: number;
  emptyCatch: number;
  logOnlyCatch: number;
  genericThrow: number;
  maxLogicalOps: number;
  foreignAccesses: number;
  localAccesses: number;
  dbCalls: number;
  dbCallsInLoop: number;
  duplicatedLines: number;
}

export interface UnitInfo {
  id: string;
  file: string;
  className?: string;
  name: string;
  kind: 'method' | 'function' | 'constructor' | 'accessor' | 'arrow';
  startLine: number;
  endLine: number;
  metrics: UnitMetrics;
  calls: string[];
  loopCalls?: string[];
}

export type ClassKind = 'controller' | 'provider' | 'module' | 'entity' | 'dto' | 'other';

export interface ClassMetrics {
  loc: number;
  methods: number;
  attributes: number;
  wmc: number;
  cbo: number;
  rfc: number;
  lcom: number;
  tcc: number;
  dit: number;
  noc: number;
  injections: number;
  atfd: number;
}

export interface ClassInfo {
  id: string;
  file: string;
  name: string;
  kind: ClassKind;
  module?: string;
  isAbstract: boolean;
  metrics: ClassMetrics;
}

export interface ModuleInfo {
  name: string;
  file: string;
  isGlobal: boolean;
  imports: string[];
  providers: string[];
  controllers: string[];
  exports: string[];
  ca: number;
  ce: number;
  instability: number;
  abstractness: number;
  distance: number;
}

export interface FileInfo {
  file: string;
  loc: number;
  lloc: number;
  commentLines: number;
  duplicatedLines: number;
  git?: GitFileStats;
}

export interface GitFileStats {
  churn90: number;
  churn180: number;
  commits180: number;
  authors: number;
  ageDays: number;
  daysSinceChange: number;
}

export interface SmellInstance {
  smell: string;
  category: 'generic' | 'nestjs';
  file: string;
  line: number;
  entity: string;
  message: string;
}

export interface EndpointInfo {
  id: string;
  method: string;
  path: string;
  controller: string;
  handler: string;
  units: string[];
  files: string[];
  enhancers: { guards: string[]; pipes: string[]; interceptors: string[]; filters: string[] };
  metrics: Record<string, number>;
  smells: Record<string, number>;
}

export interface Summary {
  [metric: string]: { median: number; p90: number; max: number; mean: number };
}

export interface AppInfo {
  totals: Record<string, number>;
  endpointDistribution: Summary;
  concentration: Record<string, number>;
  aboveThresholds: Record<string, number>;
  smellDensityPerKLloc: Record<string, number>;
  hygiene: Record<string, number>;
  cycles: { files: string[][]; modules: string[][] };
  hotspots: { file: string; score: number; churn180: number; cc: number }[];
}

export interface ResolutionStats {
  internalResolved: number;
  internalUnresolved: number;
  external: number;
  interfaceResolved: number;
  interfaceAmbiguous: number;
  coverage: number;
}

export interface Report {
  tool: { name: 'endpointlens'; version: string };
  generatedAt: string;
  root: string;
  thresholds: Thresholds;
  resolution: ResolutionStats;
  app: AppInfo;
  endpoints: EndpointInfo[];
  units: UnitInfo[];
  classes: ClassInfo[];
  modules: ModuleInfo[];
  files: FileInfo[];
  smells: SmellInstance[];
}

export interface Thresholds {
  longMethodLloc: number;
  complexMethodCc: number;
  complexMethodCognitive: number;
  deepNesting: number;
  longParameterList: number;
  godClassWmc: number;
  godClassTcc: number;
  godClassAtfd: number;
  featureEnvyAtfd: number;
  featureEnvyLaa: number;
  complexConditionalOps: number;
  duplicationTokens: number;
  fatControllerCc: number;
  fatControllerLloc: number;
  constructorOverInjection: number;
  godServiceControllers: number;
  godServiceLoc: number;
  endpointCcTotal: number;
  endpointCognitiveTotal: number;
  endpointSmells: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  longMethodLloc: 50,
  complexMethodCc: 10,
  complexMethodCognitive: 15,
  deepNesting: 4,
  longParameterList: 4,
  godClassWmc: 47,
  godClassTcc: 1 / 3,
  godClassAtfd: 5,
  featureEnvyAtfd: 3,
  featureEnvyLaa: 1 / 3,
  complexConditionalOps: 3,
  duplicationTokens: 50,
  fatControllerCc: 5,
  fatControllerLloc: 20,
  constructorOverInjection: 5,
  godServiceControllers: 3,
  godServiceLoc: 500,
  endpointCcTotal: 50,
  endpointCognitiveTotal: 60,
  endpointSmells: 3,
};
