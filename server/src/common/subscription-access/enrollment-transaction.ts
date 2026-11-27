import { ConflictException } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { SubscriptionAccessService } from './subscription-access.service';

/** Retry the entire transaction after PostgreSQL invalidates its snapshot. */
export async function enrollmentTransaction<T>(
    prisma: PrismaService,
    access: SubscriptionAccessService,
    teacherId: number,
    operation: (transaction: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await prisma.$transaction(async (transaction) => {
                await access.lockTeacher(transaction, teacherId);
                return operation(transaction);
            }, { isolationLevel: 'Serializable' });
        } catch (error) {
            if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'P2034') throw error;
            if (attempt >= 3) throw new ConflictException('Список учеников изменился другим запросом. Обновите страницу и повторите действие.');
        }
    }
}
