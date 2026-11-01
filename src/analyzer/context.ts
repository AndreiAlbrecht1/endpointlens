import fs from 'node:fs';
import path from 'node:path';
import { Node, Project, SourceFile } from 'ts-morph';

const IGNORED_DIRS = /^(node_modules|dist|build|\.git|coverage|\.next|out|tmp|\.turbo)$/;
const IGNORED_FILES = /(\.spec\.ts|\.test\.ts|_test\.ts|\.e2e-spec\.ts|\.e2e\.ts|\.d\.ts|\.stories\.ts|\.stub\.ts|\.mock\.ts|\.fixtures?\.ts|\.factory\.spec\.ts|\.gen\.ts|\.generated\.ts|_pb\.ts)$/;
const TEST_PATHS = /[\\/](test|tests|__tests__|e2e|test-utils|testing|stubs?|migrations?|seeds?|seeders?|fixtures?|__fixtures__|mocks?|__mocks__)[\\/]/i;
const GENERATED_PATHS = /[\\/](generated|__generated__|[\w-]*-generated|[\w-]*api-client)[\\/]|[\\/]api[\\/]functional[\\/]/i;

export interface Context {
  root: string;
  project: Project;
  files: SourceFile[];
  inProject(node: Node): boolean;
  rel(file: string | SourceFile): string;
}

export interface LoadOptions {
  tsconfig?: string;
  includeTests?: boolean;
}

export function loadContext(root: string, opts: LoadOptions = {}): Context {
  const absRoot = path.resolve(root);
  const tsconfig = opts.tsconfig ?? path.join(absRoot, 'tsconfig.json');
  const hasTsconfig = fs.existsSync(tsconfig);
  const project = new Project({
    tsConfigFilePath: hasTsconfig ? tsconfig : undefined,
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
    compilerOptions: hasTsconfig ? undefined : { experimentalDecorators: true, allowJs: false },
  });

  const shouldAnalyze = (file: string) => {
    const relative = '/' + path.relative(absRoot, file);
    if (!file.endsWith('.ts') || IGNORED_FILES.test(file)) return false;
    if (GENERATED_PATHS.test(relative)) return false;
    return opts.includeTests || !TEST_PATHS.test(relative);
  };

  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.test(entry.name)) walk(full);
      } else if (shouldAnalyze(full)) {
        project.addSourceFileAtPath(full);
      }
    }
  };
  walk(absRoot);

  const files = project.getSourceFiles();
  const projectPaths = new Set(files.map((f) => f.getFilePath() as string));

  return {
    root: absRoot,
    project,
    files,
    inProject: (node) => projectPaths.has(node.getSourceFile().getFilePath() as string),
    rel: (file) => {
      const full = typeof file === 'string' ? file : file.getFilePath();
      return path.relative(absRoot, full).split(path.sep).join('/');
    },
  };
}
