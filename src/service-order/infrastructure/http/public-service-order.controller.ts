import { Controller, Get, Param, Query } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Public } from '../../../auth/public.decorator';
import { GetPublicServiceOrderUseCase } from '../../application/use-cases/get-public-service-order.use-case';
import { GetStatusHistoryUseCase } from '../../application/use-cases/get-status-history.use-case';
import { ApiErrors } from './api-errors.decorator';
import { ServiceOrderDetailResponse } from './dtos/service-order.response';
import { ParseDocumentPipe, ParseOrderIdPipe } from './pipes';
import { presentPublicOrder } from './service-order.presenter';

@Public()
@ApiTags('ordens-servico-publico')
@Controller('publico/ordens-servico')
export class PublicServiceOrderController {
  constructor(
    private readonly getOrder: GetPublicServiceOrderUseCase,
    private readonly getHistory: GetStatusHistoryUseCase,
  ) {}

  @Get(':id')
  @ApiOperation({
    summary: 'Consulta pública da OS, sem JWT',
    description: 'Exige o CPF/CNPJ do dono como prova de posse.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiQuery({
    name: 'numDocumento',
    description: 'CPF/CNPJ do dono, com ou sem máscara',
  })
  @ApiOkResponse({ type: ServiceOrderDetailResponse })
  @ApiErrors(400, 403, 404)
  async findOne(
    @Param('id', ParseOrderIdPipe) id: string,
    @Query('numDocumento', ParseDocumentPipe) document: string,
  ): Promise<ServiceOrderDetailResponse> {
    const order = await this.getOrder.execute({ orderId: id, document });
    return presentPublicOrder(order, await this.getHistory.execute(id));
  }
}
