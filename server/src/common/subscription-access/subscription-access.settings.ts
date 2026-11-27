import type { ConfigService } from '@nestjs/config';

export const TRIAL_DAYS = 7;
export const TRIAL_STUDENTS = 2;
export const DAY_MS = 86_400_000;

export function accessSettings(config: ConfigService, now = new Date()) {
    const enabled = String(config.get('SUBSCRIPTION_ACCESS_ENABLED', 'false')) === 'true';
    const raw = String(config.get('SUBSCRIPTION_ACCESS_STARTED_AT', ''));
    const startsAt = new Date(raw);
    if (enabled && (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(raw) || !Number.isFinite(startsAt.getTime()))) {
        throw new Error('SUBSCRIPTION_ACCESS_STARTED_AT: требуется постоянная дата запуска ISO с часовым поясом');
    }
    return { enabled: enabled && startsAt <= now, startsAt };
}
