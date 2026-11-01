import { Injectable } from '@nestjs/common';

@Injectable()
export class AppConfigService {
  get(key: string) {
    return key;
  }
}
