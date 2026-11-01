import { Body, Controller, Get, Post, Res } from '@nestjs/common';
import { ExternalDto } from 'shared-lib';
import { ScopedService } from './index';
import { ItemEntity } from './item.entity';

@Controller('extras')
export class ExtrasController {
  constructor(private readonly scoped: ScopedService) {}

  @Get('download')
  download(@Res() res: any) {
    res.send(this.scoped.hello());
  }

  @Post('external')
  external(@Body() dto: ExternalDto) {
    return dto;
  }

  @Get('item')
  async item(): Promise<ItemEntity> {
    return new ItemEntity();
  }
}
