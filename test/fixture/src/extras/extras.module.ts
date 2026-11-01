import { Module } from '@nestjs/common';
import { ExtrasController } from './extras.controller';
import { ScopedService } from './index';
import { CliService } from './cli.service';
import { UsersService } from '../users/users.service';

@Module({ controllers: [ExtrasController], providers: [ScopedService, CliService, UsersService] })
export class ExtrasModule {}
