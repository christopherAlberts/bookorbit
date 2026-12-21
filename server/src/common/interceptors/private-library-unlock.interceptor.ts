import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import type { FastifyRequest } from 'fastify';

import { applyPrivateLibraryUnlock } from '../utils/private-library-unlock.utils';

@Injectable()
export class PrivateLibraryUnlockInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const user = (request as unknown as { user?: { privateLibrariesUnlocked?: boolean } }).user;

    if (user) applyPrivateLibraryUnlock(user, request.cookies);

    return next.handle();
  }
}
