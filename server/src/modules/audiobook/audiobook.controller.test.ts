import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { fileValidators } from '../../common/utils/file-range.utils';
import { AudiobookController } from './audiobook.controller';

describe('AudiobookController.serveAsset', () => {
  const service = { getAsset: vi.fn() };
  const controller = new AudiobookController(service as never);

  let directory: string;
  let path: string;
  const size = 10;
  const mtimeMs = 1_700_000_000_000;
  const validators = fileValidators({ id: 41, size, mtimeMs });
  const user = { id: 7 } as never;

  function makeReply() {
    const reply = { header: vi.fn(), type: vi.fn(), status: vi.fn(), send: vi.fn() };
    reply.header.mockReturnValue(reply);
    reply.status.mockReturnValue(reply);
    return reply;
  }

  beforeEach(async () => {
    vi.resetAllMocks();
    directory = await mkdtemp(join(tmpdir(), 'audiobook-serve-'));
    path = join(directory, 'book.m4b');
    await writeFile(path, '0123456789');
    service.getAsset.mockResolvedValue({
      id: 41,
      absolutePath: path,
      format: 'm4b',
      sizeBytes: size,
      mtimeMs,
    });
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('serves m4b as audio/mp4 with Accept-Ranges and validators', async () => {
    const reply = makeReply();

    await controller.serveAsset(30, 'aud_one', user, undefined, reply as never);

    expect(reply.type).toHaveBeenCalledWith('audio/mp4');
    expect(reply.header).toHaveBeenCalledWith('Accept-Ranges', 'bytes');
    expect(reply.header).toHaveBeenCalledWith('ETag', validators.etag);
    expect(reply.header).toHaveBeenCalledWith('Last-Modified', validators.lastModified);
    expect(reply.header).toHaveBeenCalledWith('Content-Length', size);
    expect(reply.status).not.toHaveBeenCalled();
  });

  it('serves mp3 as audio/mpeg', async () => {
    service.getAsset.mockResolvedValue({
      id: 41,
      absolutePath: path,
      format: 'mp3',
      sizeBytes: size,
      mtimeMs,
    });
    const reply = makeReply();

    await controller.serveAsset(30, 'aud_one', user, undefined, reply as never);

    expect(reply.type).toHaveBeenCalledWith('audio/mpeg');
  });

  it('clamps an overlong Range end instead of answering 416', async () => {
    const reply = makeReply();

    await controller.serveAsset(30, 'aud_one', user, 'bytes=0-999', reply as never);

    expect(reply.status).toHaveBeenCalledWith(206);
    expect(reply.header).toHaveBeenCalledWith('Content-Range', 'bytes 0-9/10');
    expect(reply.header).toHaveBeenCalledWith('Content-Length', 10);
  });

  it('supports suffix ranges for end-of-file moov atoms', async () => {
    const reply = makeReply();

    await controller.serveAsset(30, 'aud_one', user, 'bytes=-4', reply as never);

    expect(reply.status).toHaveBeenCalledWith(206);
    expect(reply.header).toHaveBeenCalledWith('Content-Range', 'bytes 6-9/10');
    expect(reply.header).toHaveBeenCalledWith('Content-Length', 4);
  });

  it('resumes from the offset when If-Range matches the file', async () => {
    const reply = makeReply();

    await controller.serveAsset(30, 'aud_one', user, 'bytes=4-', reply as never, validators.etag);

    expect(reply.status).toHaveBeenCalledWith(206);
    expect(reply.header).toHaveBeenCalledWith('Content-Range', 'bytes 4-9/10');
  });

  it('sends the whole file when If-Range names an older copy', async () => {
    const reply = makeReply();

    await controller.serveAsset(30, 'aud_one', user, 'bytes=4-', reply as never, '"an-older-file"');

    expect(reply.status).not.toHaveBeenCalled();
    expect(reply.header).toHaveBeenCalledWith('Content-Length', size);
    expect(reply.header).not.toHaveBeenCalledWith('Content-Range', expect.anything());
  });

  it('refuses a range that starts past the end of the file', async () => {
    const reply = makeReply();

    await controller.serveAsset(30, 'aud_one', user, 'bytes=10-', reply as never);

    expect(reply.status).toHaveBeenCalledWith(416);
    expect(reply.header).toHaveBeenCalledWith('Content-Range', 'bytes */10');
  });

  it('answers 304 when If-None-Match matches the current ETag', async () => {
    const reply = makeReply();

    await controller.serveAsset(30, 'aud_one', user, undefined, reply as never, undefined, validators.etag);

    expect(reply.status).toHaveBeenCalledWith(304);
  });
});
