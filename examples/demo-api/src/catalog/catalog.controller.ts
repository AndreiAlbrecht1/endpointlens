import { Controller, Get, Query } from '@nestjs/common';
import { CatalogService } from './catalog.service';

@Controller('products')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  search(@Query('category') category?: string, @Query('maxPrice') maxPrice?: string) {
    return this.catalog.search(category, maxPrice ? Number(maxPrice) : undefined);
  }
}
