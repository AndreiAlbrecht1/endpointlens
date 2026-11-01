import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

const { EndpointLensModule } = require('../../../dist/nest');

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(new ValidationPipe());

  const mode = process.env.ENDPOINTLENS ?? '';
  if (mode !== 'off' && mode !== 'noop') {
    EndpointLensModule.setup('quality', app, { report: './quality-report.json', runtime: mode !== 'static' });
  }
  if (mode === 'noop') {
    const { tap } = require('rxjs');
    app.useGlobalInterceptors({ intercept: (_context: any, next: any) => next.handle().pipe(tap({ complete: () => undefined })) });
  }

  await app.listen(process.env.PORT ?? 3000, '0.0.0.0');
  console.log('API em http://localhost:3000 · qualidade em /quality · métricas em /metrics');
}

bootstrap();
