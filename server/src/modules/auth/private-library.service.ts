import { BadRequestException, Inject, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { compare, hash } from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyReply, FastifyRequest } from 'fastify';
import '@fastify/cookie';

import { DB } from '../../db/db.module';
import * as schema from '../../db/schema';
import type { PrivateLibraryUnlockStatus } from '@bookorbit/types';

import { PRIVATE_LIBRARY_COOKIE_NAME } from '../../common/utils/private-library-unlock.utils';

const PRIVATE_LIBRARY_COOKIE_TTL_HOURS = 4;
const MIN_PASSWORD_LENGTH = 8;

@Injectable()
export class PrivateLibraryService {
  private readonly logger = new Logger(PrivateLibraryService.name);

  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  async getStatus(userId: number, req: FastifyRequest): Promise<PrivateLibraryUnlockStatus> {
    const user = await this.db.query.users.findFirst({
      columns: { privateLibraryPasswordHash: true },
      where: eq(schema.users.id, userId),
    });

    const unlocked = this.isUnlocked(req);
    const hasCustomPassword = user?.privateLibraryPasswordHash !== null && user?.privateLibraryPasswordHash !== undefined;

    return { unlocked, hasCustomPassword };
  }

  async unlock(userId: number, password: string, reply: FastifyReply): Promise<{ success: boolean; unlocked: boolean }> {
    const user = await this.db.query.users.findFirst({
      columns: { passwordHash: true, privateLibraryPasswordHash: true },
      where: eq(schema.users.id, userId),
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const hashToVerify = user.privateLibraryPasswordHash ?? user.passwordHash;
    const isValid = await compare(password, hashToVerify);

    if (!isValid) {
      this.logger.warn(`[private-library.unlock] [fail] userId=${userId} error="invalid password" - unlock failed`);
      throw new UnauthorizedException('Invalid password');
    }

    this.setUnlockedCookie(reply);
    this.logger.log(`[private-library.unlock] [end] userId=${userId} - private libraries unlocked`);

    return { success: true, unlocked: true };
  }

  lock(reply: FastifyReply): { success: boolean; unlocked: boolean } {
    this.clearUnlockedCookie(reply);
    return { success: true, unlocked: false };
  }

  async changePassword(userId: number, currentPassword: string, newPassword: string, reply: FastifyReply): Promise<void> {
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      throw new BadRequestException(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }

    const user = await this.db.query.users.findFirst({
      columns: { passwordHash: true, privateLibraryPasswordHash: true },
      where: eq(schema.users.id, userId),
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const hashToVerify = user.privateLibraryPasswordHash ?? user.passwordHash;
    const isValid = await compare(currentPassword, hashToVerify);

    if (!isValid) {
      this.logger.warn(`[private-library.change-password] [fail] userId=${userId} error="invalid current password" - password change failed`);
      throw new UnauthorizedException('Current password is incorrect');
    }

    const newPasswordHash = await hash(newPassword, 12);

    await this.db.update(schema.users).set({ privateLibraryPasswordHash: newPasswordHash }).where(eq(schema.users.id, userId));

    this.setUnlockedCookie(reply);
    this.logger.log(`[private-library.change-password] [end] userId=${userId} - private library password changed`);
  }

  isUnlocked(req: FastifyRequest): boolean {
    const cookie = req.cookies?.[PRIVATE_LIBRARY_COOKIE_NAME];
    return cookie === 'true';
  }

  private setUnlockedCookie(reply: FastifyReply): void {
    const ttlSeconds = PRIVATE_LIBRARY_COOKIE_TTL_HOURS * 60 * 60;

    reply.setCookie(PRIVATE_LIBRARY_COOKIE_NAME, 'true', {
      httpOnly: true,
      sameSite: 'strict',
      path: '/api',
      maxAge: ttlSeconds,
      secure: 'auto',
    });
  }

  private clearUnlockedCookie(reply: FastifyReply): void {
    reply.setCookie(PRIVATE_LIBRARY_COOKIE_NAME, '', {
      httpOnly: true,
      sameSite: 'strict',
      path: '/api',
      maxAge: 0,
      secure: 'auto',
    });
  }
}
