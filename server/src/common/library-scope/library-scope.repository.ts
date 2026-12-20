import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, type SQL } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { AccessLevel } from '@bookorbit/types';

import { DB } from '../../db/db.module';
import * as schema from '../../db/schema';
import { libraries, userLibraryAccess } from '../../db/schema';

export interface LibraryScopeFilterOptions {
  excludePasswordProtected?: boolean;
}

/**
 * The one place that reads a requesting user's own library grants. Everything else asks
 * `LibraryScopeService`, so an API key's library limit applies everywhere at once.
 */
@Injectable()
export class LibraryScopeRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  async findAllIds(options: LibraryScopeFilterOptions = {}): Promise<number[]> {
    const clauses: SQL[] = [];
    if (options.excludePasswordProtected) {
      clauses.push(eq(libraries.passwordProtected, false));
    }
    const rows = await this.db
      .select({ id: libraries.id })
      .from(libraries)
      .where(clauses.length > 0 ? and(...clauses) : undefined)
      .orderBy(libraries.displayOrder, libraries.name);
    return rows.map(({ id }) => id);
  }

  async findExistingIds(ids: readonly number[], options: LibraryScopeFilterOptions = {}): Promise<number[]> {
    if (ids.length === 0) return [];
    const clauses: SQL[] = [inArray(libraries.id, [...ids])];
    if (options.excludePasswordProtected) {
      clauses.push(eq(libraries.passwordProtected, false));
    }
    const rows = await this.db
      .select({ id: libraries.id })
      .from(libraries)
      .where(and(...clauses))
      .orderBy(libraries.displayOrder, libraries.name);
    return rows.map(({ id }) => id);
  }

  findGrantedLevels(
    userId: number,
    accessLevels?: readonly AccessLevel[],
    options: LibraryScopeFilterOptions = {},
  ): Promise<{ id: number; accessLevel: AccessLevel }[]> {
    const clauses: (SQL | undefined)[] = [
      eq(userLibraryAccess.libraryId, libraries.id),
      eq(userLibraryAccess.userId, userId),
      accessLevels ? inArray(userLibraryAccess.accessLevel, [...accessLevels]) : undefined,
    ];
    if (options.excludePasswordProtected) {
      clauses.push(eq(libraries.passwordProtected, false));
    }
    return this.db
      .select({ id: libraries.id, accessLevel: userLibraryAccess.accessLevel })
      .from(libraries)
      .innerJoin(userLibraryAccess, and(...clauses))
      .orderBy(libraries.displayOrder, libraries.name);
  }

  async findIsSuperuser(userId: number): Promise<boolean> {
    const row = await this.db.query.users.findFirst({ columns: { isSuperuser: true }, where: eq(schema.users.id, userId) });
    return row?.isSuperuser === true;
  }

  async findGrantedLevel(userId: number, libraryId: number): Promise<AccessLevel | null> {
    const row = await this.db.query.userLibraryAccess.findFirst({
      columns: { accessLevel: true },
      where: and(eq(userLibraryAccess.userId, userId), eq(userLibraryAccess.libraryId, libraryId)),
    });
    return row?.accessLevel ?? null;
  }
}
