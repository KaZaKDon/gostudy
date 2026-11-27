import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { accessSettings, DAY_MS, TRIAL_DAYS, TRIAL_STUDENTS } from './subscription-access.settings';

type Client = PrismaService | Prisma.TransactionClient;
export type SubscriptionAccess = {
    enforced: boolean;
    state: 'disabled' | 'paid' | 'trial' | 'transition' | 'expired';
    starts_at: Date | null;
    ends_at: Date | null;
    students_limit: number | null;
    active_students: number;
    over_limit: boolean;
    can_work: boolean;
};

@Injectable()
export class SubscriptionAccessService {
    constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}

    enabled(now = new Date()) { return accessSettings(this.config, now).enabled; }

    async overview(teacherId: number, client: Client = this.prisma, now = new Date()): Promise<SubscriptionAccess> {
        const settings = accessSettings(this.config, now);
        if (!settings.enabled) return { enforced: false, state: 'disabled', starts_at: null, ends_at: null,
            students_limit: null, active_students: 0, over_limit: false, can_work: true };
        const [teacher, period, relations] = await Promise.all([
            client.user.findFirst({ where: { id: teacherId, role: 'TEACHER' }, select: { createdAt: true } }),
            client.subscriptionPeriod.findFirst({ where: { userId: teacherId, startsAt: { lte: now },
                order: { isTest: false, status: 'paid' } }, orderBy: { endsAt: 'desc' } }),
            client.teacherStudent.findMany({ where: { teacherId, status: 'ACTIVE' },
                select: { studentId: true }, distinct: ['studentId'] }),
        ]);
        if (!teacher) throw new NotFoundException('Преподаватель не найден');
        const active = relations.length;
        const transition = teacher.createdAt < settings.startsAt;
        const trialStart = new Date(Math.max(teacher.createdAt.getTime(), settings.startsAt.getTime()));
        const trialEnd = new Date(trialStart.getTime() + TRIAL_DAYS * DAY_MS);
        let state: SubscriptionAccess['state'] = 'expired';
        let startsAt: Date | null = null; let endsAt: Date | null = null; let limit = 0;
        if (period && period.endsAt > now) {
            state = 'paid'; startsAt = period.startsAt; endsAt = period.endsAt; limit = period.students;
        } else if (!period && now < trialEnd) {
            state = transition ? 'transition' : 'trial'; startsAt = trialStart; endsAt = trialEnd; limit = TRIAL_STUDENTS;
            // Existing teachers keep their pre-launch students for the transition week.
            // createdAt is immutable; archiving/restoring cannot restart the seven days.
            if (transition) {
                const legacy = await client.teacherStudent.findMany({ where: { teacherId, createdAt: { lt: settings.startsAt } },
                    select: { studentId: true }, distinct: ['studentId'] });
                limit = Math.max(limit, legacy.length);
            }
        } else {
            startsAt = period?.startsAt ?? trialStart; endsAt = period?.endsAt ?? trialEnd;
        }
        return { enforced: true, state, starts_at: startsAt, ends_at: endsAt, students_limit: limit,
            active_students: active, over_limit: active > limit, can_work: state !== 'expired' && active <= limit };
    }

    async assertCanWork(teacherId: number, client: Client = this.prisma): Promise<void> {
        this.assertOverview(await this.overview(teacherId, client));
    }

    private assertOverview(access: SubscriptionAccess) {
        if (!access.enforced) return;
        if (access.state === 'expired') throw new ForbiddenException({ code: 'SUBSCRIPTION_REQUIRED',
            message: 'Доступ завершён. Оплатите подписку в разделе «Подписка». История и данные сохранены.' });
        if (access.over_limit) throw new ForbiddenException({ code: 'SUBSCRIPTION_STUDENT_LIMIT',
            message: `Лимит — ${access.students_limit} учеников, активных — ${access.active_students}. Переведите лишних учеников в архив.`,
            students_limit: access.students_limit, active_students: access.active_students });
    }

    async lockTeacher(client: Prisma.TransactionClient, teacherId: number) {
        if (this.enabled()) await client.$queryRaw`SELECT pg_advisory_xact_lock(83104, ${teacherId}::integer)::text`;
    }

    async assertCanAddStudent(client: Prisma.TransactionClient, teacherId: number, studentId: number) {
        if (!this.enabled()) return;
        const access = await this.overview(teacherId, client);
        this.assertOverview(access);
        const current = await client.teacherStudent.findFirst({ where: { teacherId, studentId, status: 'ACTIVE' }, select: { id: true } });
        if (!current && access.active_students >= (access.students_limit ?? 0)) {
            throw new ConflictException({ code: 'SUBSCRIPTION_STUDENT_LIMIT',
                message: `Достигнут лимит: ${access.students_limit} учеников. Переведите другого ученика в архив или выберите больше мест при следующем продлении.`,
                students_limit: access.students_limit });
        }
    }

    /** Used only for catalog visibility; direct links/history remain readable. */
    visibleTeacherWhere(now = new Date()): Prisma.UserWhereInput {
        const settings = accessSettings(this.config, now);
        if (!settings.enabled) return {};
        const paid = { order: { isTest: false, status: 'paid' }, startsAt: { lte: now } };
        const trial = now.getTime() < settings.startsAt.getTime() + TRIAL_DAYS * DAY_MS
            ? {} : { createdAt: { gt: new Date(now.getTime() - TRIAL_DAYS * DAY_MS) } };
        return { OR: [
            { subscriptionPeriods: { some: { ...paid, endsAt: { gt: now } } } },
            { ...trial, subscriptionPeriods: { none: paid } },
        ] };
    }
}
