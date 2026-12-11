import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  configureApp(app);
  app.enableShutdownHooks();

  // документація API в OpenAPI: http://localhost:3000/api/docs
  const doc = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('Bet API')
      .setDescription(
        'REST API вебплатформи для ставок на спортивні та кіберспортивні події (віртуальна валюта VC)',
      )
      .setVersion('0.1.0')
      .addBearerAuth()
      .build(),
  );
  SwaggerModule.setup('api/docs', app, doc);

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  Logger.log(
    `API: http://localhost:${port}/api, документація: http://localhost:${port}/api/docs`,
    'Bootstrap',
  );
}
void bootstrap();
