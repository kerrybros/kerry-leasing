/**
 * Bring driver-contact phone numbers in line with Motive, the source of truth.
 * The Motive and Whiparound syncs do this on every run; this script is for a
 * one-off pass and for seeing what would change before it does.
 *
 *   pnpm exec tsx src/scripts/sync-driver-phones-from-motive.ts --org=<clerkOrgId>          # dry run
 *   pnpm exec tsx src/scripts/sync-driver-phones-from-motive.ts --org=<clerkOrgId> --apply
 *   pnpm exec tsx src/scripts/sync-driver-phones-from-motive.ts --all [--apply]              # every org with a Motive roster
 */
import 'dotenv/config';
import { getAppPrisma } from '../lib/prisma.js';
import { applyMotivePhones, phoneTail } from '../features/drivers/motivePhoneSource.js';

async function main() {
  const prisma = getAppPrisma();
  const apply = process.argv.includes('--apply');
  const one = process.argv.find((a) => a.startsWith('--org='))?.split('=')[1];
  const orgs = one
    ? [one]
    : process.argv.includes('--all')
      ? (await prisma.motiveDriverMaster.findMany({ select: { clerkOrgId: true }, distinct: ['clerkOrgId'] })).map((r) => r.clerkOrgId)
      : [];
  if (orgs.length === 0) throw new Error('--org=<clerkOrgId> or --all required');

  console.log(apply ? 'APPLYING' : 'DRY RUN, nothing written');
  for (const org of orgs) {
    const r = await applyMotivePhones(prisma, org, { apply });
    console.log(`\n${org}: ${r.changes.length} change(s), ${r.conflicts.length} conflict(s)`);
    for (const c of r.changes) {
      console.log(`  ${c.displayName.padEnd(28)} ${phoneTail(c.from).padEnd(9)} -> ${phoneTail(c.to).padEnd(9)} ${c.reason}`);
    }
    for (const c of r.conflicts) {
      console.log(`  CONFLICT ${c.displayName.padEnd(19)} wants ${phoneTail(c.wanted)}, held by ${c.heldBy}: ${c.why}`);
    }
  }
  process.exit(0);
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
