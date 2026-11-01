import { Injectable, NotFoundException } from '@nestjs/common';
import { UsersRepository, User } from './users.repository';

@Injectable()
export class UsersService {
  constructor(private readonly repo: UsersRepository) {}

  async get(id: number): Promise<User> {
    const user = await this.repo.findOne(id);
    if (!user) throw new NotFoundException();
    return user;
  }

  list() {
    return this.repo.find();
  }
}
