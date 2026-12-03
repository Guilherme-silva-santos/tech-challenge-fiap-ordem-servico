import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import type { AuthenticatedRequest } from '../../../auth/authenticated-request';
import { AccessTokenContext } from '../workshop/access-token.context';

@Injectable()
export class ForwardAccessTokenInterceptor implements NestInterceptor {
  constructor(private readonly accessToken: AccessTokenContext) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const { accessToken } = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest>();
    return new Observable((subscriber) =>
      this.accessToken.run(accessToken, () =>
        next.handle().subscribe(subscriber),
      ),
    );
  }
}
