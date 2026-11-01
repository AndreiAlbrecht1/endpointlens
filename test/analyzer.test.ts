import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { analyze } from '../src';

const r = analyze(path.join(__dirname, 'fixture'));
const ep = (id: string) => r.endpoints.find((e) => e.id === id)!;
const unit = (suffix: string) => r.units.find((u) => u.id.endsWith(suffix))!;

test('descobre as rotas com prefixo global', () => {
  assert.deepEqual(r.endpoints.map((e) => e.id).sort(), ['GET /api/extras/download', 'GET /api/extras/item', 'GET /api/orders',
    'POST /api/extras/external', 'POST /api/orders', 'POST /api/orders/raw']);
});

test('grafo de chamadas atravessa a injeção de dependência', () => {
  const e = ep('POST /api/orders');
  assert.ok(e.units.some((u) => u.endsWith('OrdersService.create')));
  assert.ok(e.units.some((u) => u.endsWith('UsersService.findName')));
  assert.equal(e.metrics.depth, 2);
  assert.equal(r.resolution.coverage, 1);
});

test('complexidade ciclomática e cognitiva', () => {
  assert.equal(unit('OrdersService.create').metrics.cc, 4);
  assert.equal(unit('OrdersService.create').metrics.cognitive, 3);
  assert.equal(unit('UsersService.findName').metrics.cc, 2);
  assert.equal(ep('POST /api/orders').metrics.ccTotal, 1 + 4 + 2);
});

test('acesso ao banco e consulta em laço', () => {
  const m = unit('OrdersService.create').metrics;
  assert.equal(m.dbCalls, 2);
  assert.equal(m.dbCallsInLoop, 1);
  assert.equal(ep('GET /api/orders').metrics.dbCalls, 1);
});

test('smells', () => {
  const has = (smell: string, entitySuffix: string) => r.smells.some((s) => s.smell === smell && s.entity.endsWith(entitySuffix));
  assert.ok(has('QueryInLoop', 'OrdersService.create'));
  assert.ok(has('GenericException', 'OrdersService.create'));
  assert.ok(has('DeadCode', 'UsersService.unused'));
  assert.ok(has('BodyWithoutValidation', 'POST /api/orders/raw'));
  assert.ok(!has('BodyWithoutValidation', 'POST /api/orders'));
  assert.ok(has('TypeEscape', 'OrdersController.raw'));
});

test('correções da 0.2: falsos positivos da inspeção', () => {
  const has = (smell: string, entitySuffix: string) => r.smells.some((s) => s.smell === smell && s.entity.endsWith(entitySuffix));
  assert.ok(!has('BodyWithoutValidation', 'POST /api/extras/external'));
  assert.ok(!has('GlobalModuleWithProviders', 'InfraModule'));
  assert.ok(!has('GenericException', 'CliService.run'));
  assert.ok(!r.units.some((u) => u.file.includes('generated/')));
});

test('smells novos da 0.2', () => {
  const has = (smell: string, entitySuffix: string) => r.smells.some((s) => s.smell === smell && s.entity.endsWith(entitySuffix));
  assert.ok(has('LibraryResponseObject', 'GET /api/extras/download'));
  assert.ok(has('EntityInResponse', 'GET /api/extras/item'));
  assert.ok(has('RequestScope', 'ScopedService'));
  assert.ok(has('BarrelImport', 'extras/extras.module.ts'));
  assert.ok(has('DuplicateProvider', 'UsersService'));
});

test('métricas de módulo', () => {
  const users = r.modules.find((m) => m.name === 'UsersModule')!;
  const app = r.modules.find((m) => m.name === 'AppModule')!;
  assert.equal(users.ca, 2);
  assert.equal(users.ce, 0);
  assert.equal(users.instability, 0);
  assert.equal(app.instability, 1);
});

test('métricas de classe', () => {
  const svc = r.classes.find((c) => c.name === 'OrdersService')!;
  assert.equal(svc.metrics.injections, 2);
  assert.equal(svc.metrics.wmc, 4 + 1);
  assert.ok(svc.metrics.cbo >= 1);
});
