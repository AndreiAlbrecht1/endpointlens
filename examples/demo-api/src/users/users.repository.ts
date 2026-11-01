import { Injectable } from '@nestjs/common';

export interface User { id: number; name: string; email: string; vip: boolean; blocked: boolean }

@Injectable()
export class UsersRepository {
  private readonly rows: User[] = Array.from({ length: 50 }, (_, i) => ({
    id: i + 1, name: `user${i + 1}`, email: `user${i + 1}@demo.dev`, vip: i % 7 === 0, blocked: i % 13 === 0,
  }));

  async findOne(id: number): Promise<User | undefined> {
    await new Promise((r) => setTimeout(r, 2));
    return this.rows.find((u) => u.id === id);
  }

  async find(): Promise<User[]> {
    return this.rows;
  }
}
