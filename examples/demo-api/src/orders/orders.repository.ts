import { Injectable } from '@nestjs/common';

export interface Order { id: number; userId: number; total: number; status: string; items: { sku: string; quantity: number }[] }

@Injectable()
export class OrdersRepository {
  private rows: Order[] = [];

  async save(order: Omit<Order, 'id'>): Promise<Order> {
    const saved = { ...order, id: this.rows.length + 1 };
    this.rows.push(saved);
    return saved;
  }

  async findOne(id: number): Promise<Order | undefined> {
    return this.rows.find((o) => o.id === id);
  }

  async find(): Promise<Order[]> {
    return this.rows;
  }
}
