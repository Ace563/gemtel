import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Simple concurrency limiter matching p-limit behavior with zero external dependencies.
 */
export function pLimit(concurrency: number) {
  const max = Math.max(1, Math.floor(concurrency));
  let active = 0;
  const queue: Array<() => void> = [];

  const next = () => {
    active = Math.max(0, active - 1);
    const run = queue.shift();
    if (run) run();
  };

  return function limit<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const execute = () => {
        active++;
        Promise.resolve()
          .then(fn)
          .then(
            (val) => {
              next();
              resolve(val);
            },
            (err) => {
              next();
              reject(err);
            }
          );
      };

      if (active < max) {
        execute();
      } else {
        queue.push(execute);
      }
    });
  };
}

/**
 * Escapes untrusted strings placed inside XML-like prompt attributes to mitigate prompt injection.
 */
export function escapeXmlAttr(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Wraps async Express route handlers so rejected promises always reach the error middleware.
 */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => unknown | Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
