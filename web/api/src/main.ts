import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule, ObserveInstrument } from './app.module.js';
import { configureApp } from './configure-app.js';

// LOG_FORMAT=json: one JSON object per line, for log collectors.
const logger =
  process.env.LOG_FORMAT === 'json'
    ? new ConsoleLogger({ json: true })
    : undefined;
const app = await NestFactory.create(AppModule, {
  instrument: ObserveInstrument,
  logger,
});
configureApp(app);
app.enableShutdownHooks();
await app.listen(Number(process.env.PORT ?? 3000), '0.0.0.0');
