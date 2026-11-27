import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { SubscriptionAccessService } from './subscription-access.service';
import { SubscriptionAccessInterceptor } from './subscription-access.interceptor';

@Global()
@Module({
    providers: [SubscriptionAccessService, { provide: APP_INTERCEPTOR, useClass: SubscriptionAccessInterceptor }],
    exports: [SubscriptionAccessService],
})
export class SubscriptionAccessModule {}
