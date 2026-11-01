import { Body, Controller, Get, Param, ParseIntPipe, Post } from '@nestjs/common';
import { OrdersService } from './orders.service';
import { CreateOrderDto } from './create-order.dto';

@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Post()
  create(@Body() dto: CreateOrderDto) {
    return this.orders.create(dto);
  }

  @Get('report')
  report() {
    return this.orders.report();
  }

  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.orders.get(id);
  }

  @Post('import')
  import(@Body() payload: any) {
    if (!Array.isArray(payload)) return { imported: 0 };
    let ok = 0;
    for (const row of payload) if (row && row.userId && row.items) ok++;
    return { imported: ok };
  }
}
