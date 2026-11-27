import { SubscriptionAccessService } from '../../common/subscription-access/subscription-access.service';
import { ConfigService } from '@nestjs/config';
import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { ParentChildAccessService } from '../../common/access/parent-child-access.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import {
    AccessibilityApplicationStatus,
    AccessibilityOfferType,
    UserRole,
    UserStatus,
} from '../../generated/prisma/enums';
import type { SessionUser } from '../auth/session-user';
import { NotificationsService } from '../notifications/notifications.service';
import { AccessibilityApplicationsService } from './accessibility-applications.service';

const student: SessionUser = {
    id: 9,
    role: UserRole.STUDENT,
    email: 'student@example.com',
    fullName: 'Иван Ученик',
    phone: null,
    avatarUrl: null,
    status: UserStatus.ACTIVE,
    emailVerifiedAt: new Date(),
    profileCompleted: true,
};

const parent: SessionUser = {
    ...student,
    id: 12,
    role: UserRole.PARENT,
    email: 'parent@example.com',
    fullName: 'Мария Родитель',
};

function parentAccess(allowed: boolean): ParentChildAccessService {
    return {
        hasCurrentMinorAccess: vi.fn().mockResolvedValue(allowed),
    } as unknown as ParentChildAccessService;
}

function application() {
    const now = new Date();
    return {
        id: 31,
        offerId: 4,
        teacherId: 7,
        studentId: 9,
        submittedById: 9,
        subjectId: 2,
        message: 'Нужна помощь',
        termsSnapshot: { offer_type: 'free' },
        status: AccessibilityApplicationStatus.PENDING,
        teacherComment: null,
        respondedAt: null,
        confirmationExpiresAt: null,
        confirmedAt: null,
        closedAt: null,
        createdAt: now,
        updatedAt: now,
        offer: { offerType: AccessibilityOfferType.FREE },
        teacher: { fullName: 'Анна Учитель' },
        student: { fullName: 'Иван Ученик' },
        submittedBy: { fullName: 'Иван Ученик', role: UserRole.STUDENT },
        subject: { name: 'Математика' },
    };
}

describe('AccessibilityApplicationsService', () => {
    it('creates an application with a snapshot of approved terms', async () => {
        const created = application();
        const transaction = {
            teacherStudent: {
                findUnique: vi.fn().mockResolvedValue(null),
            },
            accessibilityApplication: {
                updateMany: vi.fn().mockResolvedValue({ count: 0 }),
                findFirst: vi.fn().mockResolvedValue(null),
                count: vi.fn().mockResolvedValue(0),
                create: vi.fn().mockResolvedValue(created),
            },
            accessibilityOffer: {
                findFirst: vi.fn().mockResolvedValue({
                    id: 4,
                    teacherId: 7,
                    offerType: AccessibilityOfferType.FREE,
                    slots: 1,
                    discountPercent: null,
                    defaultDurationMonths: 3,
                    comment: 'Бесплатное место',
                    teacher: { fullName: 'Анна Учитель' },
                    subjects: [{ subject: { name: 'Математика' } }],
                }),
            },
        };
        const prisma = {
            studentProfile: {
                findUnique: vi.fn().mockResolvedValue({ birthYear: 2000 }),
            },
            $transaction: vi.fn(async (callback) => callback(transaction)),
        } as unknown as PrismaService;
        const notifications = {
            create: vi.fn().mockResolvedValue({}),
        } as unknown as NotificationsService;
        const service = new AccessibilityApplicationsService(
            prisma,
            notifications,
            parentAccess(true),
            new SubscriptionAccessService({} as never, new ConfigService({ SUBSCRIPTION_ACCESS_ENABLED: 'false' })),
        );

        await expect(service.create(student, {
            offer_id: 4,
            subject_id: 2,
            message: 'Нужна помощь',
        })).resolves.toMatchObject({
            success: true,
            application: { id: 31, status: 'pending' },
        });

        expect(transaction.accessibilityApplication.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    offerId: 4,
                    studentId: 9,
                    submittedById: 9,
                    termsSnapshot: expect.objectContaining({
                        offer_type: 'free',
                        subject_name: 'Математика',
                    }),
                }),
            }),
        );
        expect(notifications.create).toHaveBeenCalled();
    });

    it('does not allow a minor student to apply directly', async () => {
        const prisma = {
            studentProfile: {
                findUnique: vi.fn().mockResolvedValue({
                    birthYear: new Date().getFullYear() - 12,
                }),
            },
        } as unknown as PrismaService;
        const service = new AccessibilityApplicationsService(
            prisma,
            {} as NotificationsService,
            parentAccess(true),
            new SubscriptionAccessService({} as never, new ConfigService({ SUBSCRIPTION_ACCESS_ENABLED: 'false' })),
        );

        await expect(service.create(student, {
            offer_id: 4,
            subject_id: 2,
        })).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('allows only a verified linked child for a parent application', async () => {
        const prisma = {} as PrismaService;
        const access = parentAccess(false);
        const service = new AccessibilityApplicationsService(
            prisma,
            {} as NotificationsService,
            access,
            new SubscriptionAccessService({} as never, new ConfigService({ SUBSCRIPTION_ACCESS_ENABLED: 'false' })),
        );

        await expect(service.create(parent, {
            offer_id: 4,
            subject_id: 2,
            student_id: 9,
        })).rejects.toBeInstanceOf(ForbiddenException);
        expect(access.hasCurrentMinorAccess).toHaveBeenCalledWith(12, 9);
    });

    it('does not let a parent confirm after current child access is lost', async () => {
        const prisma = {
            accessibilityApplication: {
                findFirst: vi.fn().mockResolvedValue({
                    ...application(),
                    submittedById: parent.id,
                    confirmationExpiresAt: new Date(Date.now() + 60_000),
                }),
            },
            $transaction: vi.fn(),
        } as unknown as PrismaService;
        const access = parentAccess(false);
        const service = new AccessibilityApplicationsService(
            prisma,
            {} as NotificationsService,
            access,
            new SubscriptionAccessService({} as never, new ConfigService({ SUBSCRIPTION_ACCESS_ENABLED: 'false' })),
        );

        await expect(service.confirm(parent, 31))
            .rejects.toBeInstanceOf(ForbiddenException);
        expect(access.hasCurrentMinorAccess).toHaveBeenCalledWith(
            parent.id,
            student.id,
            expect.any(Date),
        );
        expect(prisma.$transaction).not.toHaveBeenCalled();
    });
});
