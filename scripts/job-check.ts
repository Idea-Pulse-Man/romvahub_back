/**
 * The job check (apply platform, recruiter) for every application not yet
 * checked by the current rules, and a count of what it found.
 *
 *   yarn bids:job-check
 *
 * The server does the same by itself a few seconds after it starts, so this is
 * only needed to see the numbers, or to run it without restarting the server.
 * Changes only the job check columns (`applyPlatform`, `viaRecruiter`,
 * `jobCheck`); `updatedAt` is left as it was.
 */
import 'dotenv/config';
import { prisma } from '../src/prisma.js';
import { checkUncheckedBids } from '../src/bids/job-check-backfill.js';
import { platformByKey } from '../src/jobs/job-check.js';

async function main() {
  const checked = await checkUncheckedBids();
  console.log(`Checked ${checked} application(s).`);

  const [groups, recruiter, total] = await Promise.all([
    prisma.bid.groupBy({ by: ['applyPlatform'], _count: { _all: true } }),
    prisma.bid.count({ where: { viaRecruiter: true } }),
    prisma.bid.count(),
  ]);
  console.log(`\n${total} application(s); ${recruiter} posted by a recruiter.\n`);
  for (const group of groups.sort((a, b) => b._count._all - a._count._all)) {
    const label = platformByKey(group.applyPlatform)?.label ?? 'No job link';
    console.log(`${String(group._count._all).padStart(6)}  ${label}`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
