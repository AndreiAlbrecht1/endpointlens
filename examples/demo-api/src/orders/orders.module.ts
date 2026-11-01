import { Module } from '@nestjs/common';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { PricingService } from './pricing.service';
import { OrdersRepository } from './orders.repository';
import { UsersModule } from '../users/users.module';
import { CatalogModule } from '../catalog/catalog.module';

@Module({
  imports: [UsersModule, CatalogModule],
  controllers: [OrdersController],
  providers: [OrdersService, PricingService, OrdersRepository],
})
export class OrdersModule {}
