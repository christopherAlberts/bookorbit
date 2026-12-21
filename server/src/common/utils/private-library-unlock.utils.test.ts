import { applyPrivateLibraryUnlock, PRIVATE_LIBRARY_COOKIE_NAME } from './private-library-unlock.utils';

describe('applyPrivateLibraryUnlock', () => {
  it('marks the user unlocked only when the session cookie is exactly true', () => {
    const unlocked = { privateLibrariesUnlocked: false };
    applyPrivateLibraryUnlock(unlocked, { [PRIVATE_LIBRARY_COOKIE_NAME]: 'true' });
    expect(unlocked.privateLibrariesUnlocked).toBe(true);

    const locked = { privateLibrariesUnlocked: true };
    applyPrivateLibraryUnlock(locked, { [PRIVATE_LIBRARY_COOKIE_NAME]: 'false' });
    expect(locked.privateLibrariesUnlocked).toBe(false);

    const missing = { privateLibrariesUnlocked: true };
    applyPrivateLibraryUnlock(missing, undefined);
    expect(missing.privateLibrariesUnlocked).toBe(false);
  });
});
