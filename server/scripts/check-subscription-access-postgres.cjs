/* Disposable schema in a dedicated test DB ONLY. No gateway calls or production data. */
require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { Client } = require('pg');
const { PrismaPg } = require('@prisma/adapter-pg');
const { ConfigService } = require('@nestjs/config');
const { PrismaClient } = require('../dist/generated/prisma/client');
const { enrollmentTransaction } = require('../dist/common/subscription-access/enrollment-transaction');
const { SubscriptionAccessService } = require('../dist/common/subscription-access/subscription-access.service');

(async () => {
    const connectionString = process.env.GOSTUDY_SUBSCRIPTION_TEST_DATABASE_URL;
    if (!connectionString || new URL(connectionString).pathname !== '/gostudy_subscription_check') {
        throw new Error('Use GOSTUDY_SUBSCRIPTION_TEST_DATABASE_URL for dedicated gostudy_subscription_check DB only');
    }
    const schema = `access_check_${randomUUID().replaceAll('-', '')}`;
    const db = new Client({ connectionString });
    let created = false; let prisma;
    await db.connect();
    try {
        assert.equal((await db.query('SELECT current_database() AS name')).rows[0].name, 'gostudy_subscription_check');
        await db.query(`CREATE SCHEMA "${schema}"`); created = true;
        await db.query(`SET search_path TO "${schema}"`);
        await db.query(`CREATE TYPE "UserRole" AS ENUM ('TEACHER','STUDENT','PARENT','ADMIN','MODERATOR');
            CREATE TYPE "TeacherStudentStatus" AS ENUM ('ACTIVE','ARCHIVED');
            CREATE TABLE users (id INTEGER PRIMARY KEY, role "UserRole" NOT NULL DEFAULT 'TEACHER', created_at TIMESTAMP(3) NOT NULL DEFAULT now());
            INSERT INTO users(id) VALUES (1800000000);
            CREATE TABLE teacher_students (id SERIAL PRIMARY KEY, teacher_id INTEGER NOT NULL, student_id INTEGER NOT NULL,
                subject_id INTEGER NOT NULL, status "TeacherStudentStatus" NOT NULL DEFAULT 'ACTIVE',
                started_at TIMESTAMPTZ(3), archived_at TIMESTAMPTZ(3), created_at TIMESTAMP(3) NOT NULL DEFAULT now(),
                updated_at TIMESTAMP(3) NOT NULL DEFAULT now(), UNIQUE(teacher_id,student_id,subject_id));`);
        await db.query(await readFile(resolve(__dirname, '../prisma/migrations/20261030120000_subscription_test_payments/migration.sql'), 'utf8'));
        await db.query(await readFile(resolve(__dirname, '../prisma/migrations/20261031120000_subscription_live_pilot/migration.sql'), 'utf8'));
        prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }, { schema }) });
        const launch = new Date(Date.now() - 60_000);
        const config = new ConfigService({ SUBSCRIPTION_ACCESS_ENABLED: 'true', SUBSCRIPTION_ACCESS_STARTED_AT: launch.toISOString() });
        const access = new SubscriptionAccessService(prisma, config);
        const teacherId = 1800000000;
        assert.equal((await access.overview(teacherId)).state, 'trial');
        async function enroll(studentId, subjectId = 1) {
            return enrollmentTransaction(prisma, access, teacherId, async (tx) => {
                await access.assertCanAddStudent(tx, teacherId, studentId);
                return tx.teacherStudent.upsert({ where: { teacherId_studentId_subjectId: { teacherId, studentId, subjectId } },
                    create: { teacherId, studentId, subjectId }, update: { status: 'ACTIVE', archivedAt: null } });
            });
        }
        const outcomes = await Promise.allSettled(Array.from({ length: 8 }, (_, n) => enroll(100 + n)));
        assert.equal(outcomes.filter((r) => r.status === 'fulfilled').length, 2);
        assert.equal((await access.overview(teacherId)).active_students, 2);
        const first = await prisma.teacherStudent.findFirst();
        await enroll(first.studentId, 2);
        assert.equal((await access.overview(teacherId)).active_students, 2);
        await prisma.teacherStudent.updateMany({ where: { teacherId, studentId: first.studentId }, data: { status: 'ARCHIVED' } });
        await enroll(999);
        await assert.rejects(enroll(first.studentId), (error) => error.getResponse?.().code === 'SUBSCRIPTION_STUDENT_LIMIT');
        // Test payments cannot grant working access after the trial ends.
        await db.query(`UPDATE users SET created_at = now() - interval '30 days'`);
        config.set('SUBSCRIPTION_ACCESS_STARTED_AT', new Date(Date.now() - 20 * 86400000).toISOString());
        await prisma.subscriptionTrial.create({ data: { userId: teacherId, expiresAt: new Date(Date.now() + 86400000), students: 100 } });
        await assert.rejects(access.assertCanWork(teacherId), (error) => error.getResponse?.().code === 'SUBSCRIPTION_REQUIRED');
        assert.equal((await prisma.user.findMany({ where: access.visibleTeacherWhere(), select: { id: true } })).length, 0);
        // A real paid period restores work. Renewal's higher future quota is not applied early.
        const order = await prisma.subscriptionOrder.create({ data: { userId: teacherId, amountKopecks: 99000,
            tariff: {}, extraBlocks: 0, status: 'paid', isTest: true } });
        const start = new Date(); const end = new Date(Date.now() + 86400000);
        await prisma.subscriptionPeriod.create({ data: { orderId: order.id, userId: teacherId, startsAt: start, endsAt: end, students: 4 } });
        await assert.rejects(access.assertCanWork(teacherId));
        // SQL constraint requires LiveDetails for real orders; fixture has the marker only, never sent to Robokassa.
        await prisma.subscriptionOrder.update({ where: { id: order.id }, data: { isTest: false, liveDetails: { schema: 1 } } });
        await access.assertCanWork(teacherId);
        assert.equal((await prisma.user.findMany({ where: access.visibleTeacherWhere(), select: { id: true } })).length, 1);
        const renewal = await prisma.subscriptionOrder.create({ data: { userId: teacherId, amountKopecks: 179000,
            tariff: {}, extraBlocks: 0, status: 'paid', isTest: false, liveDetails: { schema: 1 } } });
        await prisma.subscriptionPeriod.create({ data: { orderId: renewal.id, userId: teacherId,
            startsAt: end, endsAt: new Date(end.getTime() + 86400000), students: 100 } });
        assert.equal((await access.overview(teacherId)).students_limit, 4);
        assert.equal((await access.overview(teacherId, prisma, end)).students_limit, 100);
        console.log('PostgreSQL OK: concurrent quota, distinct students, second subject, archive/restore, test isolation, expiry, real paid access and catalog predicates');
    } finally {
        if (prisma) await prisma.$disconnect();
        if (created) await db.query(`DROP SCHEMA "${schema}" CASCADE`);
        await db.end();
    }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
