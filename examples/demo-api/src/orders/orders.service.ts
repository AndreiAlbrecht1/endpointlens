import { BadRequestException, Injectable } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';
import { PricingService } from './pricing.service';
import { UsersService } from '../users/users.service';
import { CatalogService, Product } from '../catalog/catalog.service';
import { CreateOrderDto } from './create-order.dto';

@Injectable()
export class OrdersService {
  constructor(
    private readonly orders: OrdersRepository,
    private readonly users: UsersService,
    private readonly catalog: CatalogService,
    private readonly pricing: PricingService,
  ) {}

  async create(dto: CreateOrderDto) {
    const user = await this.users.get(dto.userId);
    if (user.blocked) throw new BadRequestException('usuário bloqueado');
    const products: Product[] = [];
    for (const item of dto.items) {
      const p = this.catalog.find(item.sku);
      if (!p) throw new BadRequestException(`produto ${item.sku} não existe`);
      if (p.stock < item.quantity) throw new Error(`sem estoque para ${item.sku}`);
      products.push(p);
    }
    const total = this.pricing.price(products, dto.items.map((i) => i.quantity), user.vip, dto.coupon);
    return this.orders.save({ userId: user.id, total, status: 'created', items: dto.items });
  }

  async report() {
    const all = await this.orders.find();
    const rows = [];
    for (const o of all) {
      const owner = await this.users.get(o.userId);
      rows.push({ ...o, owner: owner.name });
    }
    return rows;
  }

  get(id: number) {
    return this.orders.findOne(id);
  }
}
