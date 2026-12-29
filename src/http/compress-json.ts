import { gzip } from 'node:zlib';
import type { NextFunction, Request, Response } from 'express';

/** Smaller answers are sent as they are: compressing them saves nothing. */
const MIN_BYTES = 1024;

/**
 * JSON answers go out gzipped to a client that takes gzip (2026-12-29, "page loading speed is very slow": the
 * lists went out as plain text, since Caddy leaves /api alone).
 *
 * Only `res.json` is touched. The live lists, the chat's stream and the file downloads never use it, so nothing
 * that streams can be held back by a compressor.
 */
export function compressJson(req: Request, res: Response, next: NextFunction): void {
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    // On every answer that could be compressed, so no cache hands a gzipped one to a client that cannot read it.
    res.vary('Accept-Encoding');
    if (req.method === 'HEAD' || !req.acceptsEncodings('gzip') || res.getHeader('Content-Encoding')) return json(body);
    const text = JSON.stringify(body) as string | undefined;
    if (text === undefined || Buffer.byteLength(text) < MIN_BYTES) return json(body);
    gzip(text, { level: 5 }, (error, zipped) => {
      // The client left, or the request was answered some other way meanwhile.
      if (res.headersSent || res.destroyed) return;
      if (error) {
        json(body);
        return;
      }
      if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      // `send` adds the length and the ETag, and answers 304 when the client has it already.
      res.send(zipped);
    });
    return res;
  };
  next();
}
