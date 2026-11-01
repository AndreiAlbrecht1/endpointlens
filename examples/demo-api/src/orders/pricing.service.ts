import { Injectable } from '@nestjs/common';
import { Product } from '../catalog/catalog.service';

@Injectable()
export class PricingService {
  price(products: Product[], quantities: number[], vip: boolean, coupon?: string): number {
    let total = 0;
    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      let unit = p.price;
      if (p.category === 'books') {
        if (quantities[i] >= 3) unit *= 0.9;
        else if (quantities[i] >= 2 && vip) unit *= 0.95;
      } else if (p.category === 'games') {
        if (vip && quantities[i] > 1) unit *= 0.85;
        else if (coupon && coupon.startsWith('GAME')) unit *= 0.9;
      } else {
        if (p.stock < 5 && !vip) unit *= 1.1;
      }
      total += unit * quantities[i];
    }
    if (coupon === 'WELCOME10' && total > 50) total *= 0.9;
    else if (coupon === 'VIP20' && vip) total *= 0.8;
    else if (coupon && !vip && total > 200) total -= 15;
    return Math.round(total * 100) / 100;
  }
}
