import { SetMetadata } from '@nestjs/common';

export const PAID_TEACHER_ACTION = 'gostudy:paid-teacher-action';
/** Auth runs first. Students/parents retain their existing permissions. */
export const PaidTeacherAction = () => SetMetadata(PAID_TEACHER_ACTION, true);
