import { PrismaPg } from '@prisma/adapter-pg';
import { attachDatabasePool } from '@vercel/functions';
import pg from 'pg';
import { PrismaClient } from './generated/prisma/client.js';
import { env } from './env.js';

/**
 * Prisma 7 connects through a driver adapter rather than an engine-owned pool,
 * so the connection string lives here rather than in `schema.prisma`.
 */
/**
 * Supabase's transaction pooler (port 6543) lends a server connection only for
 * the length of each transaction and takes hundreds of clients, so a few
 * connections per serverless instance cost nothing there; the session pooler
 * (5432) gives every client a seat of 15 in all, so one each is the most.
 */
const viaTransactionPooler = (() => {
  try {
    return new URL(env.DATABASE_URL).port === '6543';
  } catch {
    return false;
  }
})();

/**
 * The VPS: one server running all day (not Vercel, not a desktop copy, not the
 * tests). The database is far away (Supabase Tokyo), so a new connection costs
 * several round trips (TCP, TLS, sign-in) before the first query; closing them
 * 5s after use made the first click after any pause wait for that, and three
 * connections queued a page's dozen queries (2026-12-12, "loading is very
 * slow"). Here a few stay open and more may be used at once — well inside the
 * session pooler's 15 seats, with room for the backups and migrations.
 */
const longRunning = env.NODE_ENV === 'production' && !process.env.VERCEL && process.env.ROMVA_SPACE_DESKTOP !== '1';
const poolMax =
  Number(process.env.DATABASE_POOL_MAX) || (process.env.VERCEL ? (viaTransactionPooler ? 3 : 1) : longRunning ? 8 : 3);
const poolMin = longRunning ? Math.min(3, poolMax) : 0;

const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  // On Vercel each concurrent request can land in its own function instance,
  // and every instance opens its own pool — ten connections apiece exhausts
  // Postgres under a modest spike. One per instance, with a pooler
  // (PgBouncer/Neon/Supabase) doing the fan-in, is the shape that survives.
  // Locally, a few: Supabase's session pooler allows 15 clients in all, shared
  // with every Vercel instance and any other local API — ten here alone ran it
  // out ("max clients reached in session mode"). DATABASE_POOL_MAX overrides.
  max: poolMax,
  // The VPS keeps this many open between requests (pg-pool drops one the
  // server closes, so a dead one is never handed out); elsewhere none.
  min: poolMin,
  // A connection the pooler or the network dropped is noticed and replaced,
  // rather than handed to the next query ("Connection terminated unexpectedly")
  // — which a long-running local API, waiting minutes on ChatGPT, runs into.
  // On the VPS the probes start after 10s idle, so a silently lost one is found soon.
  keepAlive: true,
  keepAliveInitialDelayMillis: longRunning ? 10_000 : 0,
  // Unused connections are closed here first, after a few seconds, so none is
  // handed out after the pooler has already closed it ("Server has closed the
  // connection") — the local API polls every 15s and sat on idle ones.
  // On the VPS: the ones above `min` after a minute, and each renewed every half hour.
  idleTimeoutMillis: longRunning ? 60_000 : 5_000,
  maxLifetimeSeconds: longRunning ? 1_800 : 0,
});

// The kept connections are opened at start (pg-pool opens them only on use),
// so even the first page after a restart does not wait for them.
if (poolMin > 0) {
  void Promise.all(Array.from({ length: poolMin }, () => pool.query('SELECT 1'))).catch(() => undefined);
}

// On Vercel a function instance is paused between requests, and a paused
// instance cannot run the idle timer above: its connections stayed open,
// counted by Supabase's pooler, until the pooler's 200 client slots were all
// held by paused instances ("max client connections reached, limit: 200") and
// every request failed for minutes, sign-in included. attachDatabasePool keeps
// the instance awake until its idle connections are closed, so none is left
// open while it sleeps.
if (process.env.VERCEL) attachDatabasePool(pool);

// A connection dropped while idle (the pooler restarting) is an 'error' on the
// pool; unhandled, it would crash the instance.
pool.on('error', () => undefined);

const adapter = new PrismaPg(pool);

/**
 * A shared Upwork job written (its card: client, people, contact…): `upwork/live.ts` sets this and tells every
 * user who has the job. betaU saving a job again (`upsert`) is left out: it says the same thing over and over.
 */
export const upworkJobWrites: { changed: ((jobIds: string[]) => void) | null } = { changed: null };

/** The job ids a write names: `where.id` (one, or `{ in: [...] }`), else the written row's id. */
function writtenIds(where: unknown, result: unknown): string[] {
  const id = (where as { id?: unknown } | undefined)?.id;
  if (typeof id === 'string') return [id];
  const list = (id as { in?: unknown } | undefined)?.in;
  if (Array.isArray(list)) return list.filter((one): one is string => typeof one === 'string');
  const own = (result as { id?: unknown } | null)?.id;
  return typeof own === 'string' ? [own] : [];
}

const tell = (ids: string[], count = 1) => {
  if (ids.length > 0 && count > 0) upworkJobWrites.changed?.(ids);
};

const client = new PrismaClient({
  adapter,
  // Waiting for a connection: Prisma's default of 2s failed whole requests
  // whenever a few arrived together on an instance with one connection.
  transactionOptions: { maxWait: 15_000, timeout: 20_000 },
  log: env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
});

// A query-only extension changes no shapes: the client keeps its own type (helpers take `Prisma.TransactionClient`).
export const prisma = client.$extends({
  query: {
    upworkJob: {
      async update({ args, query }) {
        const result = await query(args);
        tell(writtenIds(args.where, result));
        return result;
      },
      async updateMany({ args, query }) {
        const result = await query(args);
        tell(writtenIds(args.where, null), (result as { count: number }).count);
        return result;
      },
    },
  },
}) as unknown as typeof client;

// Named to avoid colliding with the generated `Prisma` namespace, which is a
// different thing entirely.
export type PrismaClientInstance = typeof prisma;

/** The transaction-scoped client handed to a `$transaction` callback. */
export type PrismaTx = Parameters<Parameters<PrismaClientInstance['$transaction']>[0]>[0];
