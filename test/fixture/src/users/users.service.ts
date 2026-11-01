import { Injectable } from '@nestjs/common';

@Injectable()
export class UsersService {
  private readonly cache = new Map<string, string>();

  findName(id: string): string {
    if (this.cache.has(id)) {
      return this.cache.get(id)!;
    }
    return 'anonymous';
  }

  unused(): number {
    return 42;
  }
}
