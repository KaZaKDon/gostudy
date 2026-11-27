/* Isolated Nest HTTP check. Uses mock storage, no production DB/gateway/network calls. */
require('reflect-metadata');
const assert = require('node:assert/strict');
const { Test } = require('@nestjs/testing');
const { ConfigService } = require('@nestjs/config');
const { Reflector } = require('@nestjs/core');
const { ValidationPipe, UnauthorizedException } = require('@nestjs/common');
const { ApiExceptionFilter } = require('../dist/common/http/api-exception.filter');
const { SubscriptionAccessService } = require('../dist/common/subscription-access/subscription-access.service');
const { SubscriptionAccessInterceptor } = require('../dist/common/subscription-access/subscription-access.interceptor');
const { SubscriptionAccessController } = require('../dist/modules/subscriptions/subscription-access.controller');
const { MessagesController } = require('../dist/modules/messages/messages.controller');
const { MessagesService } = require('../dist/modules/messages/messages.service');
const { PrismaService } = require('../dist/common/prisma/prisma.service');
const { SessionAuthGuard } = require('../dist/modules/auth/session-auth.guard');
const { SessionAuthService } = require('../dist/modules/auth/session-auth.service');

(async () => {
    const now = new Date();
    const config = new ConfigService({ SUBSCRIPTION_ACCESS_ENABLED: 'true',
        SUBSCRIPTION_ACCESS_STARTED_AT: new Date(now.getTime() - 8 * 86400000).toISOString() });
    let sends = 0; let paid = false; let activeStudents = 0;
    const prisma = {
        user: { findFirst: async () => ({ createdAt: new Date(now.getTime() - 20 * 86400000) }) },
        subscriptionPeriod: { findFirst: async () => paid ? { startsAt: now, endsAt: new Date(now.getTime() + 86400000), students: 2 } : null },
        teacherStudent: { findMany: async () => Array.from({ length: activeStudents }, (_, i) => ({ studentId: i + 1 })) },
    };
    const module = await Test.createTestingModule({
        controllers: [SubscriptionAccessController, MessagesController],
        providers: [Reflector, SubscriptionAccessService, SubscriptionAccessInterceptor, SessionAuthGuard,
            { provide: ConfigService, useValue: config }, { provide: PrismaService, useValue: prisma },
            { provide: SessionAuthService, useValue: { authenticate: async (token) => {
                if (!token) throw new UnauthorizedException();
                return { id: 3, role: token === 'teacher-fixture' ? 'TEACHER' : 'STUDENT' };
            } } },
            { provide: MessagesService, useValue: { send: async () => { sends++; return { success: true }; },
                listDialogs: async () => ({ success: true, dialogs: [] }), dialogs: async () => ({ success: true, dialogs: [] }) } },
        ],
    }).compile();
    const app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    app.useGlobalFilters(new ApiExceptionFilter());
    app.useGlobalInterceptors(module.get(SubscriptionAccessInterceptor));
    await app.listen(0, '127.0.0.1');
    try {
        const base = (await app.getUrl()) + '/api/v1';
        const headers = { 'X-Auth-Token': 'teacher-fixture', 'Content-Type': 'application/json' };
        let response = await fetch(base + '/subscriptions/access'); assert.equal(response.status, 401);
        response = await fetch(base + '/subscriptions/access', { headers }); assert.equal(response.status, 200);
        assert.match(response.headers.get('cache-control'), /no-store/);
        assert.equal((await response.json()).data.state, 'expired');
        const send = (token = 'teacher-fixture') => fetch(base + '/messages/send', { method: 'POST',
            headers: { ...headers, 'X-Auth-Token': token }, body: JSON.stringify({ teacher_id: 3, student_id: 9, channel_type: 'student', message_text: 'Fixture' }) });
        response = await send(); assert.equal(response.status, 403);
        assert.equal((await response.json()).code, 'SUBSCRIPTION_REQUIRED'); assert.equal(sends, 0);
        response = await fetch(base + '/messages/dialogs', { headers }); assert.equal(response.status, 200);
        response = await send('student-fixture'); assert.equal(response.status, 201); assert.equal(sends, 1);
        paid = true;
        response = await send(); assert.equal(response.status, 201); assert.equal(sends, 2);
        activeStudents = 3;
        response = await send(); assert.equal(response.status, 403);
        assert.equal((await response.json()).code, 'SUBSCRIPTION_STUDENT_LIMIT'); assert.equal(sends, 2);
        config.set('SUBSCRIPTION_ACCESS_ENABLED', 'false');
        response = await send(); assert.equal(response.status, 201);
        response = await fetch(base + '/subscriptions/access', { headers: { ...headers, 'X-Auth-Token': 'student-fixture' } });
        assert.equal(response.status, 403);
        console.log('HTTP OK: session, private no-store access, expired teacher denied before mutation, history readable, student unaffected, paid access, quota and disabled rollout');
    } finally { await app.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
