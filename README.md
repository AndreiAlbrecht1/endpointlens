# EndpointLens

Qualidade de código por endpoint para APIs NestJS. A partir de cada rota, o EndpointLens monta o grafo de chamadas que ela executa (controller, services, repositórios, guards, pipes e interceptors), calcula cerca de 40 métricas e 26 code smells sobre esse código e mostra o resultado numa página no estilo do Swagger, no Prometheus e no Grafana.

A análise é estática: o projeto não é executado nem precisa ter as dependências instaladas.

## Instalação

```bash
npm install
npm run build
npm pack
```

No projeto NestJS:

```bash
npm install -D /caminho/para/endpointlens-0.2.0.tgz
npm install prom-client
```

## CLI

```bash
npx endpointlens analyze --git --summary
npx endpointlens ui
npx endpointlens check --max-endpoint-cc 30 --fail-on QueryInLoop,GenericException
```

| Comando | O que faz |
|---|---|
| `analyze` | Analisa o projeto e grava `quality-report.json`. `--git` inclui churn, commits e autores; `--summary` lista os endpoints mais complexos. |
| `ui` | Abre `http://localhost:4000/quality` com o relatório, sem subir a API. |
| `check` | Sai com código 1 se algum endpoint passar dos limites. Serve como gate de CI. |

## Módulo NestJS

```ts
import { EndpointLensModule } from 'endpointlens/nest';

const app = await NestFactory.create(AppModule);
EndpointLensModule.setup('quality', app, { report: './quality-report.json' });
await app.listen(3000);
```

| Rota | Conteúdo |
|---|---|
| `/quality` | Painel geral e detalhe de cada endpoint |
| `/quality/report.json` | Relatório completo |
| `/metrics` | Métricas estáticas por endpoint, latência e erros, no formato do Prometheus |

O relatório é estático: depois de mudar o código, rode `analyze` de novo e reinicie a API. As rotas do módulo não passam pelo prefixo global nem pelos guards da aplicação, então proteja-as antes de expor em produção.

## Grafana

Com a API rodando na porta 3000:

```bash
cd grafana
docker compose up -d
```

O Grafana fica em `http://localhost:3001` (admin/admin) e o Prometheus em `http://localhost:9090`. São quatro painéis: visão geral, endpoints, módulos e evolução.

## Demonstração

```bash
cd examples/demo-api
npm install
npm run build
npm run analyze
npm start
node load.js 120
```

A API de demonstração tem problemas conhecidos (consulta em laço, exceção genérica, regra de preço complexa) para os painéis terem o que mostrar.

## Smells

**NestJS:** FatController, RepositoryInController, ConstructorOverInjection, GodService, ForwardRef, BodyWithoutValidation, GenericException, QueryInLoop, GlobalModuleWithProviders, LibraryResponseObject, BarrelImport, RequestScope, EntityInResponse, DuplicateProvider.

**Genéricos:** LongMethod, ComplexMethod, DeepNesting, LongParameterList, GodClass, FeatureEnvy, DuplicatedCode, ComplexConditional, DeadCode, CyclicDependency, TypeEscape, SwallowedException.

## Testes

```bash
npm test
```

## Licença

MIT
