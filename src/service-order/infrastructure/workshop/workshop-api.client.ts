import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import CircuitBreaker from 'opossum';
import { errorMessage } from '../../../messaging/error-message';
import {
  AppMetrics,
  type BreakerState,
  type WorkshopOutcome,
} from '../../../observability/app-metrics';
import { DomainException } from '../../../shared/domain/domain.exception';
import {
  UpstreamForbiddenException,
  UpstreamUnauthorizedException,
  UpstreamUnavailableException,
} from '../../application/ports/gateway.exceptions';
import { AccessTokenContext } from './access-token.context';
import { WorkshopConfig } from './workshop.config';

export type WorkshopResource =
  'usuarios' | 'clientes' | 'veiculos' | 'pecas' | 'insumos' | 'servico';

export type ResponseParser<T> = (body: unknown) => T;

type RequestArgs = [id: string, token: string, parse: ResponseParser<unknown>];
type Breaker = CircuitBreaker<RequestArgs, unknown>;

class RejectedRequestError extends Error {}

const TRANSIENT_CLIENT_ERRORS = [408, 425, 429];
const SAFE_ID = /^[\w-]+$/;

@Injectable()
export class WorkshopApiClient implements OnModuleDestroy {
  private readonly logger = new Logger(WorkshopApiClient.name);
  private readonly breakers = new Map<WorkshopResource, Breaker>();

  constructor(
    private readonly config: WorkshopConfig,
    private readonly accessToken: AccessTokenContext,
    private readonly metrics: AppMetrics,
  ) {
    metrics.observeBreakers(
      () =>
        new Map(
          [...this.breakers].map(([resource, breaker]) => [
            resource,
            stateOf(breaker),
          ]),
        ),
    );
  }

  async find<T>(
    resource: WorkshopResource,
    id: string | number,
    parse: ResponseParser<T>,
  ): Promise<T | null> {
    const token = this.accessToken.current();
    if (!token) throw new UpstreamUnauthorizedException();
    if (!SAFE_ID.test(String(id))) return null;

    const breaker = this.breakerFor(resource);
    try {
      const result = (await breaker.fire(String(id), token, parse)) as T | null;
      this.metrics.workshopRequest(
        resource,
        result === null ? 'not_found' : 'success',
      );
      return result;
    } catch (error) {
      this.metrics.workshopRequest(resource, outcomeOf(error));
      if (error instanceof DomainException) throw error;
      if (!isOpenCircuit(error)) {
        this.logger.warn(`Falha ao consultar ${resource}: ${describe(error)}`);
      }
      throw new UpstreamUnavailableException();
    }
  }

  onModuleDestroy(): void {
    this.breakers.forEach((breaker) => breaker.shutdown());
  }

  private breakerFor(resource: WorkshopResource): Breaker {
    const existing = this.breakers.get(resource);
    if (existing) return existing;

    const request = (...args: RequestArgs) => this.request(resource, ...args);
    const breaker: Breaker = new CircuitBreaker(request, {
      name: `workshop.${resource}`,
      timeout: false,
      errorThresholdPercentage: this.config.breakerErrorPercentage,
      volumeThreshold: this.config.breakerMinimumCalls,
      resetTimeout: this.config.breakerResetMs,
      rollingCountTimeout: rollingWindowMs(this.config),
      rollingPercentilesEnabled: false,
      errorFilter: (error: unknown) =>
        error instanceof DomainException ||
        error instanceof RejectedRequestError,
    });
    breaker.on('open', () =>
      this.logger.error(`Circuito aberto: ${breaker.name}`),
    );
    breaker.on('halfOpen', () =>
      this.logger.warn(`Circuito em teste: ${breaker.name}`),
    );
    breaker.on('close', () =>
      this.logger.log(`Circuito fechado: ${breaker.name}`),
    );
    this.breakers.set(resource, breaker);
    return breaker;
  }

  private async request(
    resource: WorkshopResource,
    id: string,
    token: string,
    parse: ResponseParser<unknown>,
  ): Promise<unknown> {
    const response = await fetch(`${this.config.baseUrl}/${resource}/${id}`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(this.config.timeoutMs),
    });
    if (response.ok) return parse(await response.json());
    if (response.status === 404 && isMissingRecord(await response.text())) {
      return null;
    }
    await response.body?.cancel().catch(() => undefined);
    throw toError(response.status);
  }
}

function rollingWindowMs(config: WorkshopConfig): number {
  const slowCallsMs = config.timeoutMs * config.breakerMinimumCalls * 2;
  return Math.max(config.breakerResetMs, slowCallsMs);
}

function toError(status: number): Error {
  if (status === 401) return new UpstreamUnauthorizedException();
  if (status === 403) return new UpstreamForbiddenException();
  const rejected =
    status >= 400 && status < 500 && !TRANSIENT_CLIENT_ERRORS.includes(status);
  const message = `resposta HTTP ${status}`;
  return rejected ? new RejectedRequestError(message) : new Error(message);
}

function isMissingRecord(text: string): boolean {
  try {
    const body = JSON.parse(text) as { message?: unknown } | null;
    return (
      typeof body?.message === 'string' && !body.message.startsWith('Cannot ')
    );
  } catch {
    return false;
  }
}

function describe(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error
    ? `${errorMessage(error)} (${cause.message})`
    : errorMessage(error);
}

function isOpenCircuit(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'EOPENBREAKER';
}

function outcomeOf(error: unknown): WorkshopOutcome {
  if (isOpenCircuit(error)) return 'short_circuited';
  return error instanceof DomainException ||
    error instanceof RejectedRequestError
    ? 'rejected'
    : 'failure';
}

function stateOf(breaker: Breaker): BreakerState {
  if (breaker.opened) return 'open';
  return breaker.halfOpen ? 'half_open' : 'closed';
}
