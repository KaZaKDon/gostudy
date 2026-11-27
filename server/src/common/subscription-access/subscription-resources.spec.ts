import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { ClassroomService } from '../../modules/classroom/classroom.service';
import { ClassroomBoardService } from '../../modules/classroom/classroom-board.service';
import { TeacherRelationsService } from '../../modules/teachers/teacher-relations.service';
import { AccessibilityApplicationsService } from '../../modules/accessibility-applications/accessibility-applications.service';
import { LessonChangesService } from '../../modules/schedule/lesson-changes.service';

const teacher = { id: 7, role: 'TEACHER', emailVerifiedAt: new Date() } as any;
const student = { ...teacher, id: 9, role: 'STUDENT' };
const expired = () => ({ assertCanWork: vi.fn().mockRejectedValue(new ForbiddenException('expired')),
    assertCanAddStudent: vi.fn().mockRejectedValue(new ForbiddenException('quota')),
    lockTeacher: vi.fn().mockResolvedValue(undefined) });
const lesson = { id: 12, teacherId: 7, studentId: 9, status: 'ACTIVE', durationMinutes: 60,
    lessonDate: new Date(), session: { status: 'ACTIVE' } };

describe('Resource access and alternate mutation paths', () => {
    it.each([teacher, student])('checks lesson teacher for sync and media, viewer role: $role', async (user) => {
        const tx = { lesson: { findFirst: vi.fn().mockResolvedValue(lesson) }, lessonSession: { upsert: vi.fn() } };
        const prisma = { ...tx, $transaction: (fn: any) => fn(tx),
            teacherProfile: { findUnique: async () => ({ timezone: 'Europe/Moscow' }) }, studentProfile: { findUnique: async () => ({ timezone: 'Europe/Moscow' }) },
            lessonWorkspaceState: { findUnique: async () => null }, lessonFile: { findMany: async () => [] }, lessonMessage: { findMany: async () => [] } };
        const access = expired();
        const classroom = new ClassroomService(prisma as any, {} as any, {} as any, { listForLesson: async () => [] } as any, {} as any, {} as any, access as any);
        await expect(classroom.sync(user, { lesson_id: 12 } as any)).resolves.toMatchObject({ access: { is_read_only: true, can_join: false } });
        expect(access.assertCanWork).toHaveBeenCalledWith(7, tx);
        expect(tx.lessonSession.upsert).not.toHaveBeenCalled();
        await expect(classroom.authorizeMedia(user, 12)).rejects.toThrow('expired');
        expect(access.assertCanWork).toHaveBeenCalledWith(7, prisma);
    });
    it('does not disclose subscription state for someone else’s lesson', async () => {
        const access = expired();
        const classroom = new ClassroomService({ lesson: { findFirst: async () => null } } as any,
            {} as any, {} as any, {} as any, {} as any, {} as any, access as any);
        await expect(classroom.authorizeMedia(student, 12)).rejects.toThrow('Урок не найден');
        expect(access.assertCanWork).not.toHaveBeenCalled();
    });
    it.each([teacher, student])('blocks board writes for both participants: $role', async (user) => {
        const create = vi.fn(); const access = expired();
        const board = new ClassroomBoardService({ lesson: { findFirst: async () => lesson }, lessonBoardStroke: { create } } as any,
            {} as any, access as any);
        await expect(board.addStroke(user, { lesson_id: 12 } as any)).rejects.toThrow('expired');
        expect(access.assertCanWork).toHaveBeenCalledWith(7);
        expect(create).not.toHaveBeenCalled();
    });
    it('checks capacity before accepting a student request and preserves its pending state on failure', async () => {
        const access = expired();
        const tx = { teacherStudentRequest: { findFirst: async () => ({ id: 1, studentId: 9, status: 'PENDING' }), update: vi.fn() },
            teacherStudent: { upsert: vi.fn() } };
        const service = new TeacherRelationsService({ $transaction: (fn: any) => fn(tx) } as any, {} as any, {} as any, access as any);
        await expect(service.respondToRequest(teacher, { request_id: 1, action: 'accept' })).rejects.toThrow('quota');
        expect(access.lockTeacher).toHaveBeenCalledWith(tx, 7);
        expect(access.assertCanAddStudent).toHaveBeenCalledWith(tx, 7, 9);
        expect(tx.teacherStudent.upsert).not.toHaveBeenCalled();
        expect(tx.teacherStudentRequest.update).not.toHaveBeenCalled();
    });
    it('prevents quota bypass through archive restore', async () => {
        const access = expired();
        const tx = { teacherStudent: { findFirst: async () => ({ id: 1, studentId: 9, status: 'ARCHIVED' }), update: vi.fn() } };
        const service = new TeacherRelationsService({ $transaction: (fn: any) => fn(tx) } as any, {} as any, {} as any, access as any);
        await expect(service.updateRelationStatus(teacher, { relation_id: 1, action: 'restore' })).rejects.toThrow('quota');
        expect(access.assertCanAddStudent).toHaveBeenCalledWith(tx, 7, 9);
        expect(tx.teacherStudent.update).not.toHaveBeenCalled();
    });
    it('allows archive cleanup after expiration', async () => {
        const access = expired();
        const tx = { teacherStudent: { findFirst: async () => ({ id: 1, studentId: 9, status: 'ACTIVE' }), update: vi.fn() },
            lesson: { count: async () => 0 } };
        const service = new TeacherRelationsService({ $transaction: (fn: any) => fn(tx) } as any, {} as any, {} as any, access as any);
        await expect(service.updateRelationStatus(teacher, { relation_id: 1, action: 'archive' })).resolves.toMatchObject({ success: true });
        expect(access.assertCanWork).not.toHaveBeenCalled();
        expect(access.assertCanAddStudent).not.toHaveBeenCalled();
    });
    it('checks capacity when the family confirms an accessible education application', async () => {
        const access = expired();
        const tx = { accessibilityApplication: { update: vi.fn() }, teacherStudent: { upsert: vi.fn() } };
        const prisma = { accessibilityApplication: { findFirst: async () => ({ id: 1, studentId: 9, teacherId: 7,
            confirmationExpiresAt: new Date(Date.now() + 60_000) }) }, $transaction: (fn: any) => fn(tx) };
        const service = new AccessibilityApplicationsService(prisma as any, {} as any, {} as any, access as any);
        await expect(service.confirm(student, 1)).rejects.toThrow('quota');
        expect(access.lockTeacher).toHaveBeenCalledWith(tx, 7);
        expect(access.assertCanAddStudent).toHaveBeenCalledWith(tx, 7, 9);
        expect(tx.accessibilityApplication.update).not.toHaveBeenCalled();
        expect(tx.teacherStudent.upsert).not.toHaveBeenCalled();
    });
    it('prevents rescheduling through a student request when the teacher access has ended', async () => {
        const access = expired();
        const tx = { lesson: { findFirst: async () => ({ ...lesson, status: 'SCHEDULED', lessonDate: new Date(Date.now() + 86400000), session: null }) },
            lessonChangeRequest: { findFirst: async () => null, create: vi.fn() } };
        const service = new LessonChangesService({ $transaction: (fn: any) => fn(tx) } as any, {} as any, {} as any, access as any);
        await expect(service.requestChange(student, { lesson_id: 12, request_type: 'reschedule', comment: 'Проверка' })).rejects.toThrow('expired');
        expect(access.assertCanWork).toHaveBeenCalledWith(7, tx);
        expect(tx.lessonChangeRequest.create).not.toHaveBeenCalled();
    });
});
