import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { BodyValidationPipe } from './shared/http/body-validation.pipe';

const DEFAULT_CORS_ORIGIN = 'http://localhost:5173';

export function setupApp(
  app: INestApplication,
  env: NodeJS.ProcessEnv = process.env,
): void {
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: { upgradeInsecureRequests: null },
      },
    }),
  );
  app.useGlobalPipes(new BodyValidationPipe());
  app.enableCors({
    origin: env.CORS_ORIGIN || DEFAULT_CORS_ORIGIN,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: true,
  });

  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('service-order-service')
      .setDescription('API de ordens de serviço da oficina')
      .setVersion('0.0.1')
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Token de acesso emitido pelo monolito, sem "Bearer "',
        },
        'access-token',
      )
      .build(),
  );
  SwaggerModule.setup('docs', app, document, { jsonDocumentUrl: 'docs-json' });
}
