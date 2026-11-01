import { Injectable } from '@nestjs/common';

@Injectable()
export class CliService {
  run(path: string) {
    if (!path) throw new Error('caminho obrigatório');
    return path;
  }
}
