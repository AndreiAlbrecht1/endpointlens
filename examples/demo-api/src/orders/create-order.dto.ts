import { IsArray, IsInt, IsOptional, IsString } from 'class-validator';

export class CreateOrderDto {
  @IsInt() userId!: number;
  @IsArray() items!: { sku: string; quantity: number }[];
  @IsOptional() @IsString() coupon?: string;
}
