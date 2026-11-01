import { Module } from '@nestjs/common';
import { OrdersModule } from './orders/orders.module';
import { UsersModule } from './users/users.module';
import { CatalogModule } from './catalog/catalog.module';

@Module({ imports: [OrdersModule, UsersModule, CatalogModule] })
export class AppModule {}
