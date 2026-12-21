export const PRIVATE_LIBRARY_COOKIE_NAME = 'private_library_unlocked';

/** Marks whether this request may see password-protected libraries. */
export function applyPrivateLibraryUnlock(
  user: { privateLibrariesUnlocked?: boolean },
  cookies: Record<string, string | undefined> | undefined,
): void {
  user.privateLibrariesUnlocked = cookies?.[PRIVATE_LIBRARY_COOKIE_NAME] === 'true';
}
