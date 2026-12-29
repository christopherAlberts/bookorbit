import { describe, expect, it } from 'vitest';

import { authorsOverlap, isPlausibleTitleAuthorLink, titlesCompatibleForWork } from './work-title.utils';

describe('titlesCompatibleForWork', () => {
  it('merges edition variants of the same work', () => {
    expect(titlesCompatibleForWork('The River Chronicle', 'The River Chronicle: Enhanced Edition')).toBe(true);
    expect(titlesCompatibleForWork('The River Chronicle: Enhanced Edition', 'The River Chronicle: Anniversary Edition')).toBe(true);
  });

  it('rejects different books that share a series prefix', () => {
    expect(titlesCompatibleForWork('Orchard Tales: Spring Planting', 'Orchard Tales: Autumn Harvest')).toBe(false);
    expect(titlesCompatibleForWork('Alloy Saga: The First Alloy', 'Alloy Saga: Hidden Chronicle')).toBe(false);
  });

  it('does not bridge a bare subtitle onto unrelated qualified volumes', () => {
    expect(titlesCompatibleForWork('Tricks of the Mind', 'Magic: Tricks of the Mind')).toBe(false);
    expect(titlesCompatibleForWork('Magic: Tricks of the Mind', 'Memory: Tricks of the Mind')).toBe(false);
    expect(titlesCompatibleForWork('The First Alloy', 'Alloy Saga: The First Alloy')).toBe(false);
  });

  it('folds grown up / grownup spelling variants', () => {
    expect(titlesCompatibleForWork('Budget Like a Grown Up: Practical Money Advice', 'Budget Like a Grownup: Practical Money Advice')).toBe(true);
  });
});

describe('isPlausibleTitleAuthorLink', () => {
  it('rejects an obviously wrong stored title_author pairing', () => {
    expect(isPlausibleTitleAuthorLink('Alloy Saga: Hidden Chronicle', 'Alloy Saga: The First Alloy')).toBe(false);
  });

  it('keeps a plausible stored pairing', () => {
    expect(isPlausibleTitleAuthorLink('Alloy Saga: The First Alloy', 'Alloy Saga: The First Alloy')).toBe(true);
    expect(isPlausibleTitleAuthorLink('The River Chronicle', 'The River Chronicle: Enhanced Edition')).toBe(true);
  });
});

describe('authorsOverlap', () => {
  it('requires meaningful token overlap', () => {
    expect(authorsOverlap(['Ada Lovelace'], ['Ada Lovelace'])).toBe(true);
    expect(authorsOverlap(['Ada Lovelace'], ['Grace Hopper'])).toBe(false);
  });
});
