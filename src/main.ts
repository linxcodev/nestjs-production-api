import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';

const app = await NestFactory.create<NestExpressApplication>(AppModule, {
  logger: new ConsoleLogger({
    json: process.env.NODE_ENV === 'production',
    logLevels: ['log', 'warn', 'error', 'fatal'],
  }),
});
app.set('trust proxy', 1);
configureApp(app);

const server = app.getHttpServer();
server.keepAliveTimeout = 65_000; // above a typical load balancer idle timeout (60s)
server.headersTimeout = 66_000;

await app.listen(process.env.PORT ?? 3000, '0.0.0.0');
