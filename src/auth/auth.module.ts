import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { AuthConfig } from './auth.config';
import { JwtAuthGuard } from './jwt-auth.guard';

@Module({
  imports: [JwtModule],
  providers: [
    { provide: AuthConfig, useFactory: () => new AuthConfig() },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
})
export class AuthModule {}
