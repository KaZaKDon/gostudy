import { Injectable, UnauthorizedException, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedRequest } from '../../modules/auth/session-auth.guard';
import { PAID_TEACHER_ACTION } from './paid-teacher-action';
import { SubscriptionAccessService } from './subscription-access.service';

@Injectable()
export class SubscriptionAccessInterceptor implements NestInterceptor {
    constructor(private readonly reflector: Reflector, private readonly access: SubscriptionAccessService) {}

    async intercept(context: ExecutionContext, next: CallHandler) {
        if (context.getType() === 'http' && this.reflector.getAllAndOverride<boolean>(PAID_TEACHER_ACTION,
            [context.getHandler(), context.getClass()])) {
            const user = context.switchToHttp().getRequest<AuthenticatedRequest>().authenticatedUser;
            if (!user) throw new UnauthorizedException();
            if (user.role === 'TEACHER') await this.access.assertCanWork(user.id);
        }
        return next.handle();
    }
}
