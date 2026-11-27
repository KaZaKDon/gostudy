import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { Reflector } from '@nestjs/core';
import { of } from 'rxjs';
import { SubscriptionAccessInterceptor } from './subscription-access.interceptor';
import { PAID_TEACHER_ACTION } from './paid-teacher-action';
import { LessonsController } from '../../modules/schedule/lessons.controller';
import { HomeworkController } from '../../modules/homework/homework.controller';
import { JournalController } from '../../modules/journal/journal.controller';
import { MessagesController } from '../../modules/messages/messages.controller';
import { MaterialsController } from '../../modules/materials/materials.controller';
import { AccessibilityProgramController } from '../../modules/accessibility-program/accessibility-program.controller';

describe('Subscription request enforcement', () => {
    const protectedMethods: Array<[any, string]> = [
        [LessonsController, 'create'], [HomeworkController, 'create'], [HomeworkController, 'review'],
        [JournalController, 'saveResult'], [MessagesController, 'send'], [MaterialsController, 'create'],
        [MaterialsController, 'update'], [MaterialsController, 'submitModeration'], [MaterialsController, 'assign'],
        [AccessibilityProgramController, 'save'],
    ];
    it.each(protectedMethods)('marks %s.%s as a paid teacher action', (controller, method) => {
        expect(Reflect.getMetadata(PAID_TEACHER_ACTION, controller.prototype[method])).toBe(true);
    });
    const allowedMethods: Array<[any, string]> = [
        [LessonsController, 'options'], [HomeworkController, 'list'], [HomeworkController, 'submit'],
        [HomeworkController, 'cancel'], [MessagesController, 'dialogs'], [MessagesController, 'markRead'],
        [MessagesController, 'report'], [MaterialsController, 'delete'], [MaterialsController, 'unassign'],
    ];
    it.each(allowedMethods)('keeps reading, student submissions, complaints and cleanup available: %s.%s', (controller, method) => {
        expect(controller.prototype[method]).toBeTypeOf('function');
        expect(Reflect.getMetadata(PAID_TEACHER_ACTION, controller.prototype[method])).toBeUndefined();
    });
    it('checks a teacher after authentication and blocks the controller on failure', async () => {
        const access = { assertCanWork: vi.fn().mockRejectedValue(new Error('expired')) };
        const interceptor = new SubscriptionAccessInterceptor(new Reflector(), access as any);
        const context = { getType: () => 'http', getHandler: () => LessonsController.prototype.create, getClass: () => LessonsController,
            switchToHttp: () => ({ getRequest: () => ({ authenticatedUser: { id: 3, role: 'TEACHER' } }) }) };
        const next = { handle: vi.fn(() => of({})) };
        await expect(interceptor.intercept(context as any, next)).rejects.toThrow('expired');
        expect(access.assertCanWork).toHaveBeenCalledWith(3);
        expect(next.handle).not.toHaveBeenCalled();
    });
    it('does not impose a teacher subscription on students and parents', async () => {
        const access = { assertCanWork: vi.fn() };
        const interceptor = new SubscriptionAccessInterceptor(new Reflector(), access as any);
        for (const role of ['STUDENT', 'PARENT']) {
            await interceptor.intercept({ getType: () => 'http', getHandler: () => MessagesController.prototype.send,
                getClass: () => MessagesController, switchToHttp: () => ({ getRequest: () => ({ authenticatedUser: { role } }) }) } as any,
            { handle: () => of({}) });
        }
        expect(access.assertCanWork).not.toHaveBeenCalled();
    });
});
