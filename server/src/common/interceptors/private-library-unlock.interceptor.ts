import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import type { FastifyRequest } from 'fastify';

const PRIVATE_LIBRARY_COOKIE_NAME = 'private_library_unlocked';

@Injectable()
export class PrivateLibraryUnlockInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const user = (request as unknown as { user?: { privateLibrariesUnlocked?: boolean } }).user;

    if (user) {
      const cookie = request.cookies?.[PRIVATE_LIBRARY_COOKIE_NAME];
      user.privateLibrariesUnlocked = cookie === 'true';
    }

    return next.handle();
  }
}
