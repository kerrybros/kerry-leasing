import { describe, it, expect } from 'vitest';
import { normalizePhone } from '../../../src/features/drivers/phone.js';
import { planMotivePhones, type PhoneContact } from '../../../src/features/drivers/motivePhoneSource.js';

describe('normalizePhone', () => {
  it("accepts Motive's bare 10-digit US numbers and the shapes people type", () => {
    expect(normalizePhone('3132837360')).toBe('+13132837360');
    expect(normalizePhone('(313) 283-7360')).toBe('+13132837360');
    expect(normalizePhone('+1 313 283 7360')).toBe('+13132837360');
  });
  it('rejects anything that is not a valid number', () => {
    for (const bad of [null, undefined, '', '   ', '12345', 'not a phone']) expect(normalizePhone(bad)).toBeNull();
  });
});

const c = (id: string, motiveDriverId: number | null, phoneE164: string | null, source = 'MOTIVE_AUTO'): PhoneContact =>
  ({ id, displayName: id, motiveDriverId, phoneE164, source });
const m = (motiveDriverId: number, phone: string | null, status = 'active') => ({ motiveDriverId, phone, status });

describe('planMotivePhones', () => {
  it("replaces a Whiparound number with the driver's Motive number", () => {
    const r = planMotivePhones([c('john', 1, '+19472817360', 'WHIPAROUND_SYNC')], [m(1, '9472817353')]);
    expect(r.changes).toEqual([{ contactId: 'john', displayName: 'john', from: '+19472817360', to: '+19472817353', reason: 'motive' }]);
  });

  it('fills an empty phone from Motive', () => {
    const r = planMotivePhones([c('a', 1, null)], [m(1, '3132837360')]);
    expect(r.changes[0]).toMatchObject({ from: null, to: '+13132837360' });
  });

  it('never touches a hand-entered contact', () => {
    const r = planMotivePhones([c('a', 1, '+15550001111', 'MANUAL')], [m(1, '3132837360')]);
    expect(r.changes).toEqual([]);
  });

  it('leaves the contact alone when Motive has no usable number', () => {
    const r = planMotivePhones([c('a', 1, '+15550001111'), c('b', 2, '+15550002222'), c('x', null, '+15550003333')], [m(1, null), m(2, '123')]);
    expect(r.changes).toEqual([]);
  });

  it('moves a number to the Motive driver it belongs to and releases the old holder', () => {
    const r = planMotivePhones(
      [c('departed', 9, '+13132837360', 'WHIPAROUND_SYNC'), c('current', 1, null)],
      [m(1, '3132837360'), m(9, null, 'deactivated')],
    );
    expect(r.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ contactId: 'departed', from: '+13132837360', to: null, reason: 'released' }),
      expect.objectContaining({ contactId: 'current', from: null, to: '+13132837360', reason: 'motive' }),
    ]));
    expect(r.conflicts).toEqual([]);
  });

  it('swaps two numbers when Motive has them the other way round', () => {
    const r = planMotivePhones(
      [c('a', 1, '+13132837361'), c('b', 2, '+13132837360')],
      [m(1, '3132837360'), m(2, '3132837361')],
    );
    expect(r.changes).toHaveLength(2);
    expect(r.changes.find((x) => x.contactId === 'a')?.to).toBe('+13132837360');
    expect(r.changes.find((x) => x.contactId === 'b')?.to).toBe('+13132837361');
    expect(r.conflicts).toEqual([]);
  });

  it('reports instead of taking a number held by a hand-entered contact', () => {
    const r = planMotivePhones([c('a', 1, null), c('admin', null, '+13132837360', 'MANUAL')], [m(1, '3132837360')]);
    expect(r.changes).toEqual([]);
    expect(r.conflicts[0]).toMatchObject({ displayName: 'a', heldBy: 'admin', why: expect.stringMatching(/hand-entered/) });
  });

  it('gives a number Motive has on two drivers to the active one and reports the other', () => {
    const r = planMotivePhones(
      [c('old', 5, null), c('active', 1, null)],
      [m(5, '313-283-7360', 'deactivated'), m(1, '3132837360', 'active')],
    );
    expect(r.changes).toEqual([expect.objectContaining({ contactId: 'active', to: '+13132837360' })]);
    expect(r.conflicts).toEqual([expect.objectContaining({ displayName: 'old', why: expect.stringMatching(/both drivers/) })]);
  });

  it('changes nothing when every phone already matches Motive', () => {
    const r = planMotivePhones([c('a', 1, '+13132837360')], [m(1, '(313) 283-7360')]);
    expect(r).toEqual({ changes: [], conflicts: [] });
  });
});
