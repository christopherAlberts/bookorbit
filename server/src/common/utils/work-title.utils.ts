const EDITION_SUBTITLE =
  /\b(enhanced|anniversary|illustrated|unabridged|abridged|collector'?s?|deluxe|special|limited|remastered|revised|omnibus|expanded|complete|definitive|author'?s?)\b|\bedition\b/i;

export function normalizeComparableText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/grown\s+up\b/g, 'grownup')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitTitle(title: string): { core: string; subtitle: string } {
  const parts = title.split(/:\s+| - /);
  const core = normalizeComparableText(parts[0] ?? title);
  const subtitle = parts.length > 1 ? normalizeComparableText(parts.slice(1).join(' ')) : '';
  return { core, subtitle };
}

function isEditionSubtitle(subtitle: string): boolean {
  if (!subtitle) return false;
  const withoutEditionWords = subtitle.replace(EDITION_SUBTITLE, ' ').replace(/\s+/g, ' ').trim();
  return withoutEditionWords.length === 0 || EDITION_SUBTITLE.test(subtitle);
}

/**
 * Whether two titles name the same work for Completed counting.
 * Rejects series mates that only share a prefix ("Orchard Tales: …").
 * Accepts edition variants and bare subtitle forms of a qualified title.
 */
export function titlesCompatibleForWork(leftTitle: string | null | undefined, rightTitle: string | null | undefined): boolean {
  if (!leftTitle?.trim() || !rightTitle?.trim()) return false;
  const leftFull = normalizeComparableText(leftTitle);
  const rightFull = normalizeComparableText(rightTitle);
  if (!leftFull || !rightFull) return false;
  if (leftFull === rightFull) return true;

  const left = splitTitle(leftTitle);
  const right = splitTitle(rightTitle);

  if (left.core === right.core) {
    if (!left.subtitle || !right.subtitle) return true;
    if (left.subtitle === right.subtitle) return true;
    return isEditionSubtitle(left.subtitle) && isEditionSubtitle(right.subtitle);
  }

  // Do not bridge "Series: Subtitle" ↔ bare "Subtitle" here. That transitively collapses
  // unrelated volumes that share a subtitle (e.g. Magic/Memory/Hypnosis: Tricks of the Mind).
  // Hardcover ↔ local identity for bare-subtitle editions comes from ISBN, attempts, or states.

  return false;
}

export function authorsOverlap(left: readonly string[], right: readonly string[]): boolean {
  const leftTokens = tokenSet(left);
  const rightTokens = tokenSet(right);
  if (leftTokens.size === 0 || rightTokens.size === 0) return false;
  let shared = 0;
  for (const token of leftTokens) {
    if (rightTokens.has(token)) shared += 1;
  }
  return shared / Math.max(leftTokens.size, rightTokens.size) >= 0.5;
}

function tokenSet(names: readonly string[]): Set<string> {
  const tokens = new Set<string>();
  for (const name of names) {
    for (const token of normalizeComparableText(name).split(' ')) {
      if (token.length > 1) tokens.add(token);
    }
  }
  return tokens;
}

/**
 * Stored title_author links are trusted for sync/import, but Completed counting ignores
 * ones whose titles clearly name different works.
 */
export function isPlausibleTitleAuthorLink(localTitle: string | null | undefined, hardcoverTitle: string | null | undefined): boolean {
  return titlesCompatibleForWork(localTitle, hardcoverTitle);
}
