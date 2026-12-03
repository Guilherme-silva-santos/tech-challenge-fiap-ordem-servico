import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { AuthConfig } from './auth.config';
import type {
  AuthenticatedRequest,
  AuthenticatedUser,
} from './authenticated-request';
import { IS_PUBLIC } from './public.decorator';

const BEARER_PREFIX = 'Bearer ';
const ROLES = ['admin', 'funcionario', 'mecanico'];
const MAX_USER_ID = 2_147_483_647;

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly config: AuthConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const { authorization } = request.headers;
    if (!authorization?.startsWith(BEARER_PREFIX)) {
      throw new UnauthorizedException('Token de acesso não informado');
    }
    const token = authorization.slice(BEARER_PREFIX.length);
    request.user = await this.verify(token);
    request.accessToken = token;
    return true;
  }

  private async verify(token: string): Promise<AuthenticatedUser> {
    try {
      const payload: unknown = await this.jwt.verifyAsync(token, {
        secret: this.config.accessSecret,
        algorithms: ['HS256'],
      });
      return toUser(payload);
    } catch {
      throw new UnauthorizedException('Token de acesso inválido ou expirado');
    }
  }
}

function toUser(payload: unknown): AuthenticatedUser {
  const { sub, roles } = payload as { sub?: unknown; roles?: unknown };
  const validId =
    typeof sub === 'number' &&
    Number.isInteger(sub) &&
    sub > 0 &&
    sub <= MAX_USER_ID;
  if (!validId || typeof roles !== 'string' || !ROLES.includes(roles)) {
    throw new Error('payload inválido');
  }
  return { id: sub, isAdmin: roles === 'admin' };
}
