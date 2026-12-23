import type { Request, RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';

/**
 * What one betaU token (Upwork token, `rmu_…`) may send in an hour (PLAN.md §3 A.3, 2026-12-18), so a
 * script with a token can't flood the jobs every Upwork user shares. The website and the Qt app are not
 * limited here. A user may have several tokens: each has its own hour.
 *
 *   saves       POST /jobs (each holds up to 50 jobs)
 *   quickFind   POST /quick-find/question, /quick-find/run, /quick-find/nobody
 *   logs        POST /betau-logs (each holds up to 300 lines)
 *   other       the rest betaU calls: the AI and mail tasks (looked for once a minute), the watch heartbeat…
 *
 * Asking how a quick find with a key goes (GET /quick-find/run/:id, every 3 seconds while it runs) is not
 * counted: it reads the user's own search, kept in memory. Changeable at run time (the tests lower them).
 */
export const TOKEN_LIMITS = { saves: 120, quickFind: 300, logs: 300, other: 600 };

type Group = keyof typeof TOKEN_LIMITS;

const WHAT: Record<Group, string> = { saves: 'saves', quickFind: 'quick-find requests', logs: 'log requests', other: 'requests' };

function groupOf(req: Request): Group | null {
  const path = req.path.replace(/\/+$/, '');
  if (req.method === 'POST' && path === '/jobs') return 'saves';
  if (req.method === 'POST' && /^\/quick-find\/(?:question|run|nobody)$/.test(path)) return 'quickFind';
  if (req.method === 'POST' && path === '/betau-logs') return 'logs';
  if (req.method === 'GET' && /^\/quick-find\/run\/[^/]+$/.test(path)) return null;
  return 'other';
}

function limiter(group: Group): RequestHandler {
  return rateLimit({
    windowMs: 60 * 60_000,
    limit: () => TOKEN_LIMITS[group],
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `${group} ${req.user?.upworkTokenId ?? ''}`,
    handler: (req, res, _next, options) => {
      const reset = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
      const minutes = reset ? Math.max(1, Math.ceil((reset.getTime() - Date.now()) / 60_000)) : 60;
      res.status(options.statusCode).json({
        error: {
          code: 'TOO_MANY_REQUESTS',
          message: `This betaU token sent more than ${TOKEN_LIMITS[group]} ${WHAT[group]} in an hour. Wait ${minutes} minute${minutes === 1 ? '' : 's'}.`,
        },
      });
    },
  });
}

const limiters: Record<Group, RequestHandler> = { saves: limiter('saves'), quickFind: limiter('quickFind'), logs: limiter('logs'), other: limiter('other') };

/** Mounted below `requireAuth` on the Upwork routes: only a request made with an Upwork token is counted. */
export const tokenLimits: RequestHandler = (req, res, next) => {
  const group = req.user?.upworkTokenId ? groupOf(req) : null;
  if (!group) {
    next();
    return;
  }
  limiters[group](req, res, next);
};
