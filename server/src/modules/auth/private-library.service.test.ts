import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { hash } from 'bcryptjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PrivateLibraryService } from './private-library.service';

describe('PrivateLibraryService', () => {
  const findFirst = vi.fn();
  const updateWhere = vi.fn();
  const updateSet = vi.fn(() => ({ where: updateWhere }));
  const update = vi.fn(() => ({ set: updateSet }));

  const db = {
    query: {
      users: {
        findFirst,
      },
    },
    update,
  };

  const service = new PrivateLibraryService(db as never);
  const reply = { setCookie: vi.fn() };

  beforeEach(() => {
    findFirst.mockReset();
    update.mockClear();
    updateSet.mockClear();
    updateWhere.mockReset();
    reply.setCookie.mockReset();
  });

  it('reports unlocked status from the cookie and whether a custom password exists', async () => {
    findFirst.mockResolvedValue({ privateLibraryPasswordHash: 'hash' });
    const locked = await service.getStatus(1, { cookies: {} } as never);
    expect(locked).toEqual({ unlocked: false, hasCustomPassword: true });

    findFirst.mockResolvedValue({ privateLibraryPasswordHash: null });
    const unlocked = await service.getStatus(1, { cookies: { private_library_unlocked: 'true' } } as never);
    expect(unlocked).toEqual({ unlocked: true, hasCustomPassword: false });
  });

  it('unlocks with the account password when no custom private library password is set', async () => {
    const passwordHash = await hash('account-pass', 12);
    findFirst.mockResolvedValue({ passwordHash, privateLibraryPasswordHash: null });

    const result = await service.unlock(7, 'account-pass', reply as never);

    expect(result).toEqual({ success: true, unlocked: true });
    expect(reply.setCookie).toHaveBeenCalledWith(
      'private_library_unlocked',
      'true',
      expect.objectContaining({ httpOnly: true, maxAge: 4 * 60 * 60, path: '/api' }),
    );
  });

  it('rejects an invalid unlock password', async () => {
    const passwordHash = await hash('account-pass', 12);
    findFirst.mockResolvedValue({ passwordHash, privateLibraryPasswordHash: null });

    await expect(service.unlock(7, 'wrong', reply as never)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(reply.setCookie).not.toHaveBeenCalled();
  });

  it('clears the unlock cookie on lock', () => {
    const result = service.lock(reply as never);

    expect(result).toEqual({ success: true, unlocked: false });
    expect(reply.setCookie).toHaveBeenCalledWith(
      'private_library_unlocked',
      '',
      expect.objectContaining({ httpOnly: true, maxAge: 0, path: '/api' }),
    );
  });

  it('changes the private library password after verifying the current one', async () => {
    const passwordHash = await hash('current-pass', 12);
    findFirst.mockResolvedValue({ passwordHash, privateLibraryPasswordHash: null });
    updateWhere.mockResolvedValue(undefined);

    await service.changePassword(3, 'current-pass', 'new-password', reply as never);

    expect(update).toHaveBeenCalled();
    expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ privateLibraryPasswordHash: expect.any(String) }));
    expect(reply.setCookie).toHaveBeenCalledWith('private_library_unlocked', 'true', expect.any(Object));
  });

  it('rejects short private library passwords', async () => {
    await expect(service.changePassword(3, 'current-pass', 'short', reply as never)).rejects.toBeInstanceOf(BadRequestException);
  });
});
