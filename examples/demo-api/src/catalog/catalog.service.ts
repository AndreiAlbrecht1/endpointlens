import { Injectable } from '@nestjs/common';

export interface Product { sku: string; price: number; stock: number; category: string }

@Injectable()
export class CatalogService {
  private readonly products: Product[] = Array.from({ length: 30 }, (_, i) => ({
    sku: `SKU-${i}`, price: 10 + i * 3, stock: i % 5 === 0 ? 0 : 20 - (i % 20), category: ['books', 'games', 'tools'][i % 3],
  }));

  find(sku: string): Product | undefined {
    return this.products.find((p) => p.sku === sku);
  }

  search(category?: string, maxPrice?: number) {
    return this.products.filter((p) => (!category || p.category === category) && (maxPrice === undefined || p.price <= maxPrice));
  }
}
