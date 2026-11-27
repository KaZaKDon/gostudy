import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service';
import { SubscriptionAccessService } from './subscription-access.service';
import { validateEnvironment } from '../../config/validate-environment';

const launch = new Date('2026-11-10T12:00:00Z');
const day = 86_400_000;
const enabled = { SUBSCRIPTION_ACCESS_ENABLED: 'true', SUBSCRIPTION_ACCESS_STARTED_AT: launch.toISOString() };

describe('Subscription access', () => {
    let prisma: any; let service: SubscriptionAccessService;
    beforeEach(() => {
        vi.useFakeTimers(); vi.setSystemTime(launch);
        prisma = {
            user: { findFirst: vi.fn(async () => ({ createdAt: new Date('2026-10-01T00:00:00Z') })) },
            subscriptionPeriod: { findFirst: vi.fn(async () => null) },
            teacherStudent: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
            $queryRaw: vi.fn(async () => []),
        };
        service = new SubscriptionAccessService(prisma, new ConfigService(enabled));
    });
    afterEach(() => vi.useRealTimers());

    it('keeps deployment and future activation inert, without DB reads', async () => {
        const disabled = new SubscriptionAccessService(prisma, new ConfigService({}));
        expect(await disabled.overview(3)).toMatchObject({ enforced: false, can_work: true });
        vi.setSystemTime(new Date(launch.getTime() - 1));
        expect(await service.overview(3)).toMatchObject({ state: 'disabled' });
        expect(prisma.user.findFirst).not.toHaveBeenCalled();
    });
    it('existing accounts get exactly seven days from fixed launch, not from login or restart', async () => {
        expect(await service.overview(3)).toMatchObject({ state: 'transition', ends_at: new Date(launch.getTime() + 7 * day), students_limit: 2 });
        vi.setSystemTime(new Date(launch.getTime() + 7 * day - 1));
        expect((await service.overview(3)).can_work).toBe(true);
        vi.setSystemTime(new Date(launch.getTime() + 7 * day));
        await expect(service.assertCanWork(3)).rejects.toMatchObject({ response: { code: 'SUBSCRIPTION_REQUIRED' } });
        const restarted = new SubscriptionAccessService(prisma, new ConfigService(enabled));
        expect((await restarted.overview(3)).state).toBe('expired');
    });
    it('new accounts get seven days from registration and two distinct students', async () => {
        const registered = new Date(launch.getTime() + 3 * day);
        prisma.user.findFirst.mockResolvedValue({ createdAt: registered });
        vi.setSystemTime(new Date(registered.getTime() + day));
        expect(await service.overview(7)).toMatchObject({ state: 'trial', starts_at: registered,
            ends_at: new Date(registered.getTime() + 7 * day), students_limit: 2 });
        expect(prisma.teacherStudent.findMany).toHaveBeenCalledWith(expect.objectContaining({ distinct: ['studentId'] }));
    });
    it('preserves legacy student capacity during the transition week', async () => {
        prisma.teacherStudent.findMany.mockResolvedValue([{ studentId: 5 }, { studentId: 6 }, { studentId: 7 }]);
        expect(await service.overview(3)).toMatchObject({ state: 'transition', students_limit: 3, active_students: 3, can_work: true });
        expect(prisma.teacherStudent.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { teacherId: 3, createdAt: { lt: launch } },
        }));
    });
    it('uses only started periods belonging to a PAID REAL order, not test trials or future renewals', async () => {
        const endsAt = new Date(launch.getTime() + 30 * day);
        prisma.subscriptionPeriod.findFirst.mockResolvedValue({ startsAt: launch, endsAt, students: 4 });
        expect(await service.overview(3)).toMatchObject({ state: 'paid', students_limit: 4, ends_at: endsAt });
        expect(prisma.subscriptionPeriod.findFirst).toHaveBeenCalledWith({
            where: { userId: 3, startsAt: { lte: launch }, order: { isTest: false, status: 'paid' } }, orderBy: { endsAt: 'desc' },
        });
        expect(prisma).not.toHaveProperty('subscriptionTrial');
    });
    it('paid expiry does not grant a new free trial, even during the transition week', async () => {
        prisma.subscriptionPeriod.findFirst.mockResolvedValue({ startsAt: new Date(launch.getTime() - 30 * day), endsAt: launch, students: 2 });
        expect(await service.overview(3)).toMatchObject({ state: 'expired', can_work: false });
    });
    it('blocks work above the current period quota without removing any students', async () => {
        prisma.subscriptionPeriod.findFirst.mockResolvedValue({ startsAt: launch, endsAt: new Date(launch.getTime() + day), students: 2 });
        prisma.teacherStudent.findMany.mockResolvedValue([{ studentId: 5 }, { studentId: 6 }, { studentId: 7 }]);
        expect(await service.overview(3)).toMatchObject({ over_limit: true, can_work: false, students_limit: 2 });
        await expect(service.assertCanWork(3)).rejects.toMatchObject({ response: { code: 'SUBSCRIPTION_STUDENT_LIMIT' } });
    });
    it('blocks an additional student at capacity but permits a second subject for the same student', async () => {
        prisma.user.findFirst.mockResolvedValue({ createdAt: launch });
        prisma.teacherStudent.findMany.mockResolvedValue([{ studentId: 5 }, { studentId: 6 }]);
        await expect(service.assertCanAddStudent(prisma, 3, 9)).rejects.toMatchObject({ response: { code: 'SUBSCRIPTION_STUDENT_LIMIT' } });
        prisma.teacherStudent.findFirst.mockResolvedValue({ id: 1 });
        await expect(service.assertCanAddStudent(prisma, 3, 5)).resolves.toBeUndefined();
    });
    it('serializes membership changes using the same teacher lock as live payments', async () => {
        await service.lockTeacher(prisma, 3);
        expect(prisma.$queryRaw.mock.calls[0][0].join('?')).toContain('pg_advisory_xact_lock(83104, ?::integer)');
        expect(prisma.$queryRaw.mock.calls[0][1]).toBe(3);
    });
    it('omits expired teachers from search while preserving the active paid/new teacher predicates', () => {
        vi.setSystemTime(new Date(launch.getTime() + 8 * day));
        expect(service.visibleTeacherWhere()).toMatchObject({ OR: [
            { subscriptionPeriods: { some: { order: { isTest: false, status: 'paid' } } } },
            { createdAt: { gt: new Date(launch.getTime() + day) }, subscriptionPeriods: { none: { order: { isTest: false, status: 'paid' } } } },
        ] });
    });
    it('does not silently disable restrictions on an invalid activation date', async () => {
        const broken = new SubscriptionAccessService({} as PrismaService, new ConfigService({ ...enabled, SUBSCRIPTION_ACCESS_STARTED_AT: '' }));
        await expect(broken.overview(3)).rejects.toThrow('SUBSCRIPTION_ACCESS_STARTED_AT');
    });
    it('refuses startup with mandatory access but closed public payments', () => {
        expect(() => validateEnvironment({ ...enabled, DATABASE_URL: 'postgresql://fixture' })).toThrow('открытой оплаты');
        expect(() => validateEnvironment({ ...enabled, DATABASE_URL: 'postgresql://fixture', ROBOKASSA_LIVE_ALL_TEACHERS: 'true',
            ROBOKASSA_LIVE_ENABLED: 'true', ROBOKASSA_LIVE_REVIEWED: 'true', ROBOKASSA_FISCAL_WORKER_ENABLED: 'true' })).not.toThrow();
    });
});
