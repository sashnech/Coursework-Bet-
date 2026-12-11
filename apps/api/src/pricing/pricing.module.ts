import { Global, Module } from '@nestjs/common';
import { PricingService } from './pricing.service';
import { MarketsBuilder } from './markets.builder';

@Global()
@Module({ providers: [PricingService, MarketsBuilder], exports: [PricingService, MarketsBuilder] })
export class PricingModule {}
