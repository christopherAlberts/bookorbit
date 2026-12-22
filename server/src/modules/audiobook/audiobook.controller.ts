import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Res,
} from '@nestjs/common';
import { createReadStream } from 'node:fs';
import { basename } from 'node:path';

import type { FastifyReply } from 'fastify';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ResolvesMergedBook } from '../../common/decorators/resolves-merged-book.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { contentDispositionHeader } from '../../common/utils/content-disposition.utils';
import { fileValidators, planFileResponse } from '../../common/utils/file-range.utils';
import { AudiobookService } from './audiobook.service';
import { CreateAudiobookBookmarkDto } from './dto/create-audiobook-bookmark.dto';
import { CreateAudiobookListeningHistoryDto } from './dto/create-audiobook-listening-history.dto';
import { PutAudiobookPlaybackStateDto } from './dto/put-audiobook-playback-state.dto';
import { UpdateAudiobookBookmarkDto } from './dto/update-audiobook-bookmark.dto';

const AUDIO_MIME_TYPES: Record<string, string> = {
  m4b: 'audio/mp4',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  opus: 'audio/ogg; codecs=opus',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
};

@Controller('audiobooks')
export class AudiobookController {
  constructor(private readonly service: AudiobookService) {}

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/manifest')
  getManifest(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.service.getManifest(bookId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/assets/:assetId/content')
  async serveAsset(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('assetId') assetId: string,
    @CurrentUser() user: RequestUser,
    @Headers('range') rangeHeader: string | undefined,
    @Res() reply: FastifyReply,
    @Headers('if-range') ifRange?: string,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    const asset = await this.service.getAsset(bookId, assetId, user);
    const mimeType = AUDIO_MIME_TYPES[asset.format.toLowerCase()] ?? 'application/octet-stream';
    const validators = fileValidators({ id: asset.id, size: asset.sizeBytes, mtimeMs: asset.mtimeMs });

    reply.header('Accept-Ranges', 'bytes');
    reply.header('ETag', validators.etag);
    reply.header('Last-Modified', validators.lastModified);
    reply.header('Cache-Control', 'private, no-cache');
    reply.header('Content-Disposition', contentDispositionHeader('inline', basename(asset.absolutePath), 'audiobook'));
    reply.type(mimeType);

    const plan = planFileResponse(asset.sizeBytes, validators, { range: rangeHeader, ifRange, ifNoneMatch });
    switch (plan.kind) {
      case 'not-modified':
        reply.status(304).send();
        return;
      case 'unsatisfiable':
        reply.status(416).header('Content-Range', `bytes */${asset.sizeBytes}`).send();
        return;
      case 'partial':
        reply.status(206);
        reply.header('Content-Range', `bytes ${plan.start}-${plan.end}/${asset.sizeBytes}`);
        reply.header('Content-Length', plan.end - plan.start + 1);
        reply.send(createReadStream(asset.absolutePath, { start: plan.start, end: plan.end }));
        return;
      case 'full':
        reply.header('Content-Length', asset.sizeBytes);
        reply.send(createReadStream(asset.absolutePath));
        return;
    }
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/playback-state')
  getPlaybackState(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.service.getPlaybackState(bookId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Put(':bookId/playback-state')
  putPlaybackState(@Param('bookId', ParseIntPipe) bookId: number, @Body() dto: PutAudiobookPlaybackStateDto, @CurrentUser() user: RequestUser) {
    return this.service.putPlaybackState(bookId, dto, user);
  }

  @Delete(':bookId/playback-state')
  @HttpCode(HttpStatus.NO_CONTENT)
  deletePlaybackState(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.service.deletePlaybackState(bookId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/bookmarks')
  listBookmarks(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.service.listBookmarks(bookId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Post(':bookId/bookmarks')
  createBookmark(@Param('bookId', ParseIntPipe) bookId: number, @Body() dto: CreateAudiobookBookmarkDto, @CurrentUser() user: RequestUser) {
    return this.service.createBookmark(bookId, dto, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Patch(':bookId/bookmarks/:bookmarkId')
  updateBookmark(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('bookmarkId', ParseUUIDPipe) bookmarkId: string,
    @Body() dto: UpdateAudiobookBookmarkDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.updateBookmark(bookId, bookmarkId, dto, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Delete(':bookId/bookmarks/:bookmarkId')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteBookmark(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('bookmarkId', ParseUUIDPipe) bookmarkId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.deleteBookmark(bookId, bookmarkId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/listening-history')
  listListeningHistory(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.service.listListeningHistory(bookId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Post(':bookId/listening-history')
  createListeningHistory(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Body() dto: CreateAudiobookListeningHistoryDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.createListeningHistory(bookId, dto, user);
  }
}
