import { Controller, ForbiddenException, Get, Header, Req, UseGuards } from '@nestjs/common';
import { SubscriptionAccessService } from '../../common/subscription-access/subscription-access.service';
import { type AuthenticatedRequest, SessionAuthGuard } from '../auth/session-auth.guard';

@Controller('subscriptions')
@UseGuards(SessionAuthGuard)
export class SubscriptionAccessController {
    constructor(private readonly access: SubscriptionAccessService) {}

    @Get('access')
    @Header('Cache-Control', 'private, no-store, max-age=0')
    async overview(@Req() request: AuthenticatedRequest) {
        if (request.authenticatedUser.role !== 'TEACHER') throw new ForbiddenException('Раздел доступен преподавателю');
        return { success: true, data: await this.access.overview(request.authenticatedUser.id) };
    }
}
