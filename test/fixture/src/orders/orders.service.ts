import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UsersService } from '../users/users.service';
import { CreateOrderDto } from './create-order.dto';

@Injectable()
export class OrdersService {
  constructor(
    @InjectRepository(Object) private readonly repo: Repository<any>,
    private readonly users: UsersService,
  ) {}

  async create(dto: CreateOrderDto) {
    const name = this.users.findName(dto.userId);
    for (const item of dto.items) {
      await this.repo.findOne({ where: { item } });
    }
    if (dto.items.length > 10 && name !== 'anonymous') {
      throw new Error('too many');
    }
    return this.repo.save({ name });
  }

  list() {
    return this.repo.find();
  }
}
