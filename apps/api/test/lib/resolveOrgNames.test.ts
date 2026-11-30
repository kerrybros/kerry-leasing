import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/lib/prisma.js', () => ({
  getAppPrisma: () => ({
    clerkDevProdOrgMap: {
      findMany: async () => [{ devOrgId: 'org_dev_a', prodOrgId: 'org_prod_a' }],
    },
  }),
}));

const { resolveOrgNames } = await import('../../src/lib/mapOrgId.js');

const live: Record<string, string> = { org_prod_a: 'Customer A', org_live_b: 'Customer B' };
const getName = async (id: string) => {
  if (!live[id]) throw new Error('not found');
  return live[id];
};

describe('resolveOrgNames', () => {
  it('names a dev org id through its mapped prod org', async () => {
    const names = await resolveOrgNames(['org_dev_a'], getName);
    expect(names.get('org_dev_a')).toBe('Customer A');
  });

  it('names an id Clerk knows directly', async () => {
    const names = await resolveOrgNames(['org_live_b'], getName);
    expect(names.get('org_live_b')).toBe('Customer B');
  });

  it('leaves an unknown id unnamed so the caller can fall back to the id', async () => {
    const names = await resolveOrgNames(['org_gone', 'org_gone'], getName);
    expect(names.has('org_gone')).toBe(false);
  });
});
