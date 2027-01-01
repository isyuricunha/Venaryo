import type { Response } from 'express';
import type { DiscoveryProgress } from '@aiostreams/core';

/** Same authenticated response, with an optional progress envelope. The
 * ordinary JSON reply remains untouched unless progress was actually sent. */
export function discoveryResponse<
  P extends object = DiscoveryProgress,
  R extends object = Record<string, never>,
>(res: Response, enabled: boolean, maxPreviewBytes = Infinity) {
  let streaming = false;
  let closed = false;
  let frames = 0;
  let previewBytes = 0;
  res.once('close', () => {
    closed = true;
  });
  return {
    observe: enabled
      ? (progress: P) => {
          if (
            closed ||
            res.writableEnded ||
            res.writableNeedDrain ||
            frames >= 256
          )
            return false;
          const line = JSON.stringify({ type: 'progress', ...progress }) + '\n';
          const bytes = Buffer.byteLength(line);
          if (previewBytes + bytes > maxPreviewBytes) return false;
          previewBytes += bytes;
          if (!streaming) {
            res.set({
              'Content-Type': 'application/x-ndjson; charset=utf-8',
              'Cache-Control': 'no-store',
              'X-Accel-Buffering': 'no',
            });
            streaming = true;
          }
          frames++;
          res.write(line);
          (res as Response & { flush?: () => void }).flush?.();
          return true;
        }
      : undefined,
    send: (data: object, result?: R) => {
      if (closed || res.writableEnded) return;
      if (streaming)
        res.end(JSON.stringify({ ...result, type: 'result', data }) + '\n');
      else res.json(data);
    },
  };
}
