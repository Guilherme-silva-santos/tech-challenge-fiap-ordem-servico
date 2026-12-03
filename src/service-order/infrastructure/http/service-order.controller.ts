import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthenticatedUser } from '../../../auth/authenticated-request';
import { CurrentUser } from '../../../auth/current-user.decorator';
import { AdvanceServiceOrderStatusUseCase } from '../../application/use-cases/advance-service-order-status.use-case';
import { ApproveQuoteUseCase } from '../../application/use-cases/approve-quote.use-case';
import { GetAverageExecutionTimeUseCase } from '../../application/use-cases/get-average-execution-time.use-case';
import { GetServiceOrderUseCase } from '../../application/use-cases/get-service-order.use-case';
import { GetStatusHistoryUseCase } from '../../application/use-cases/get-status-history.use-case';
import { ListServiceOrdersUseCase } from '../../application/use-cases/list-service-orders.use-case';
import { OpenServiceOrderUseCase } from '../../application/use-cases/open-service-order.use-case';
import { RemoveServiceOrderItemUseCase } from '../../application/use-cases/remove-service-order-item.use-case';
import { RemoveServiceOrderUseCase } from '../../application/use-cases/remove-service-order.use-case';
import { SetServiceOrderItemUseCase } from '../../application/use-cases/set-service-order-item.use-case';
import type { ServiceOrderItemType } from '../../domain/service-order-item';
import type { ServiceOrder } from '../../domain/service-order.entity';
import type { ServiceOrderStatus } from '../../domain/service-order-status';
import { ApiErrors } from './api-errors.decorator';
import { OpenServiceOrderRequest } from './dtos/open-service-order.request';
import {
  AverageExecutionTimeResponse,
  ServiceOrderDetailResponse,
  ServiceOrderResponse,
} from './dtos/service-order.response';
import { SetPartRequest } from './dtos/set-part.request';
import { SetServiceRequest } from './dtos/set-service.request';
import { SetSupplyRequest } from './dtos/set-supply.request';
import { UpdateStatusRequest } from './dtos/update-status.request';
import { ForwardAccessTokenInterceptor } from './forward-access-token.interceptor';
import {
  ParseCatalogIdPipe,
  ParseCustomerFilterPipe,
  ParseOrderIdPipe,
  ParseStatusFilterPipe,
} from './pipes';
import { fromPublicStatus, PUBLIC_STATUSES } from './public-status';
import {
  presentAverageTime,
  presentOrder,
  presentOrderDetail,
} from './service-order.presenter';

@ApiTags('ordens-servico')
@ApiBearerAuth('access-token')
@ApiErrors(401)
@UseInterceptors(ForwardAccessTokenInterceptor)
@Controller('ordens-servico')
export class ServiceOrderController {
  constructor(
    private readonly advanceStatus: AdvanceServiceOrderStatusUseCase,
    private readonly approveQuote: ApproveQuoteUseCase,
    private readonly getAverageTime: GetAverageExecutionTimeUseCase,
    private readonly getOrder: GetServiceOrderUseCase,
    private readonly getHistory: GetStatusHistoryUseCase,
    private readonly listOrders: ListServiceOrdersUseCase,
    private readonly openOrder: OpenServiceOrderUseCase,
    private readonly removeItem: RemoveServiceOrderItemUseCase,
    private readonly removeOrder: RemoveServiceOrderUseCase,
    private readonly setItem: SetServiceOrderItemUseCase,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Abre uma ordem de serviço' })
  @ApiCreatedResponse({ type: ServiceOrderDetailResponse })
  @ApiErrors(400, 403, 404, 503)
  async open(
    @Body() body: OpenServiceOrderRequest,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ServiceOrderDetailResponse> {
    const order = await this.openOrder.execute({
      mechanicId: body.mecanicoId,
      customerId: body.clienteId,
      vehicleId: body.veiculoId,
      userId: user.id,
    });
    return this.detail(order);
  }

  @Get()
  @ApiOperation({
    summary: 'Lista as ordens de serviço por prioridade',
    description:
      'Em execução, aguardando aprovação, em diagnóstico e recebida, mais antigas primeiro. Finalizadas e entregues só aparecem com ?status=.',
  })
  @ApiQuery({ name: 'status', enum: PUBLIC_STATUSES, required: false })
  @ApiQuery({ name: 'clienteId', type: String, required: false })
  @ApiOkResponse({ type: [ServiceOrderResponse] })
  @ApiErrors(400)
  async list(
    @Query('status', ParseStatusFilterPipe) status?: ServiceOrderStatus,
    @Query('clienteId', ParseCustomerFilterPipe) customerId?: string,
  ): Promise<ServiceOrderResponse[]> {
    const orders = await this.listOrders.execute({ status, customerId });
    return orders.map(presentOrder);
  }

  @Get('metricas/tempo-medio')
  @ApiOperation({ summary: 'Tempo médio de execução das ordens de serviço' })
  @ApiOkResponse({ type: AverageExecutionTimeResponse })
  async averageTime(): Promise<AverageExecutionTimeResponse> {
    return presentAverageTime(await this.getAverageTime.execute());
  }

  @Get(':id')
  @ApiOperation({ summary: 'Busca uma ordem de serviço' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: ServiceOrderDetailResponse })
  @ApiErrors(400, 404)
  async findOne(
    @Param('id', ParseOrderIdPipe) id: string,
  ): Promise<ServiceOrderDetailResponse> {
    return this.detail(await this.getOrder.execute(id));
  }

  @Patch(':id/status')
  @ApiOperation({ summary: 'Avança o status da ordem de serviço' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: ServiceOrderDetailResponse })
  @ApiErrors(400, 404, 409)
  async updateStatus(
    @Param('id', ParseOrderIdPipe) id: string,
    @Body() body: UpdateStatusRequest,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ServiceOrderDetailResponse> {
    const order = await this.advanceStatus.execute({
      orderId: id,
      status: fromPublicStatus(body.status)!,
      userId: user.id,
    });
    return this.detail(order);
  }

  @Post(':id/aprovar-orcamento')
  @ApiOperation({ summary: 'Aprova o orçamento da ordem de serviço' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiCreatedResponse({ type: ServiceOrderDetailResponse })
  @ApiErrors(400, 404, 409)
  async approve(
    @Param('id', ParseOrderIdPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ServiceOrderDetailResponse> {
    return this.detail(
      await this.approveQuote.execute({ orderId: id, userId: user.id }),
    );
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove a ordem de serviço',
    description:
      'Uma OS em andamento também é cancelada. Em execução, exige administrador.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiNoContentResponse()
  @ApiErrors(400, 403, 404, 409)
  async remove(
    @Param('id', ParseOrderIdPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    await this.removeOrder.execute({
      orderId: id,
      actor: { kind: 'USER', userId: user.id, isAdmin: user.isAdmin },
    });
  }

  @Post(':id/servicos')
  @ApiOperation({
    summary: 'Inclui serviço na ordem de serviço ou altera a quantidade',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiCreatedResponse({ type: ServiceOrderDetailResponse })
  @ApiErrors(400, 403, 404, 409, 503)
  setService(
    @Param('id', ParseOrderIdPipe) id: string,
    @Body() body: SetServiceRequest,
  ): Promise<ServiceOrderDetailResponse> {
    return this.addItem(id, 'SERVICE', body.servicoId, body.quantidade);
  }

  @Delete(':id/servicos/:servicoId')
  @ApiOperation({ summary: 'Remove serviço da ordem de serviço' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam({ name: 'servicoId', type: Number })
  @ApiOkResponse({ type: ServiceOrderDetailResponse })
  @ApiErrors(400, 404, 409)
  deleteService(
    @Param('id', ParseOrderIdPipe) id: string,
    @Param('servicoId', ParseCatalogIdPipe) catalogItemId: number,
  ): Promise<ServiceOrderDetailResponse> {
    return this.deleteItem(id, 'SERVICE', catalogItemId);
  }

  @Post(':id/pecas')
  @ApiOperation({
    summary: 'Inclui peça na ordem de serviço ou altera a quantidade',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiCreatedResponse({ type: ServiceOrderDetailResponse })
  @ApiErrors(400, 403, 404, 409, 503)
  setPart(
    @Param('id', ParseOrderIdPipe) id: string,
    @Body() body: SetPartRequest,
  ): Promise<ServiceOrderDetailResponse> {
    return this.addItem(id, 'PART', body.pecaId, body.qtd);
  }

  @Delete(':id/pecas/:pecaId')
  @ApiOperation({ summary: 'Remove peça da ordem de serviço' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam({ name: 'pecaId', type: Number })
  @ApiOkResponse({ type: ServiceOrderDetailResponse })
  @ApiErrors(400, 404, 409)
  deletePart(
    @Param('id', ParseOrderIdPipe) id: string,
    @Param('pecaId', ParseCatalogIdPipe) catalogItemId: number,
  ): Promise<ServiceOrderDetailResponse> {
    return this.deleteItem(id, 'PART', catalogItemId);
  }

  @Post(':id/insumos')
  @ApiOperation({
    summary: 'Inclui insumo na ordem de serviço ou altera a quantidade',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiCreatedResponse({ type: ServiceOrderDetailResponse })
  @ApiErrors(400, 403, 404, 409, 503)
  setSupply(
    @Param('id', ParseOrderIdPipe) id: string,
    @Body() body: SetSupplyRequest,
  ): Promise<ServiceOrderDetailResponse> {
    return this.addItem(id, 'SUPPLY', body.insumoId, body.qtdConsumida);
  }

  @Delete(':id/insumos/:insumoId')
  @ApiOperation({ summary: 'Remove insumo da ordem de serviço' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam({ name: 'insumoId', type: Number })
  @ApiOkResponse({ type: ServiceOrderDetailResponse })
  @ApiErrors(400, 404, 409)
  deleteSupply(
    @Param('id', ParseOrderIdPipe) id: string,
    @Param('insumoId', ParseCatalogIdPipe) catalogItemId: number,
  ): Promise<ServiceOrderDetailResponse> {
    return this.deleteItem(id, 'SUPPLY', catalogItemId);
  }

  private async addItem(
    orderId: string,
    type: ServiceOrderItemType,
    catalogItemId: number,
    quantity: number,
  ): Promise<ServiceOrderDetailResponse> {
    return this.detail(
      await this.setItem.execute({ orderId, type, catalogItemId, quantity }),
    );
  }

  private async deleteItem(
    orderId: string,
    type: ServiceOrderItemType,
    catalogItemId: number,
  ): Promise<ServiceOrderDetailResponse> {
    return this.detail(
      await this.removeItem.execute({ orderId, type, catalogItemId }),
    );
  }

  private async detail(
    order: ServiceOrder,
  ): Promise<ServiceOrderDetailResponse> {
    return presentOrderDetail(order, await this.getHistory.execute(order.id));
  }
}
