import { describe, it, expect } from 'vitest';
import { reduceCheck, pendingRollShortfalls, rollsBelowZero, summariseRollActivity } from './rollGuard';

describe('reduceCheck — a Reduce counts what is already on its way out', () => {
    it('allows taking the whole roll', () => {
        const c = reduceCheck({ ackedKg: 54.1, pending: [], weight: 54.1 });
        expect(c.over).toBe(false);
        expect(c.left).toBeCloseTo(0);
    });

    it('refuses a second reduce while the first still waits for acknowledgement (15 Oct, roll 0659)', () => {
        const c = reduceCheck({ ackedKg: 54.1, pending: [{ wkg: -54.1 }], weight: 54.1 });
        expect(c.pendingKg).toBeCloseTo(-54.1);
        expect(c.onHand).toBeCloseTo(0);
        expect(c.over).toBe(true);
        expect(c.maxKg).toBe(0);
    });

    it('refuses reducing a roll already at zero (SRB-63, reduced again after job 1105 used it)', () => {
        expect(reduceCheck({ ackedKg: 0, pending: [], weight: 33.8 }).over).toBe(true);
    });

    it('counts a pending leftover return as stock that can be reduced', () => {
        const c = reduceCheck({ ackedKg: 0, pending: [{ wkg: 32.22 }], weight: 32.22 });
        expect(c.over).toBe(false);
    });

    it('treats rounding as zero, not a shortfall', () => {
        expect(reduceCheck({ ackedKg: 16.4, pending: [], weight: 16.4005 }).over).toBe(false);
    });

    it('does not flag an empty entry', () => {
        expect(reduceCheck({ ackedKg: 0, pending: [], weight: 0 }).over).toBe(false);
    });
});

describe('pendingRollShortfalls — flags the queue entry that would take a roll under', () => {
    const roll = { itemRef: 1802, location: 'ROLLS GODOWN', itype: 'ROLL', ackedKg: 54.1 };

    it('flags the second of two identical reduces, not the first', () => {
        const txns = [
            { ...roll, id: 8599, ts: 200, wkg: -54.1 },
            { ...roll, id: 8570, ts: 100, wkg: -54.1 }
        ];
        const out = pendingRollShortfalls(txns);
        expect([...out.keys()]).toEqual([8599]);
        expect(out.get(8599)).toBeCloseTo(-54.1);
    });

    it('stops flagging once the other copy is rejected', () => {
        const txns = [
            { ...roll, id: 8570, ts: 100, wkg: -54.1 },
            { ...roll, id: 8599, ts: 200, wkg: -54.1 }
        ];
        expect(pendingRollShortfalls(txns, [8570]).size).toBe(0);
    });

    it('flags a reduce of a roll already at zero', () => {
        const out = pendingRollShortfalls([{ ...roll, ackedKg: 0, id: 1, ts: 1, wkg: -33.8 }]);
        expect(out.get(1)).toBeCloseTo(-33.8);
    });

    it('lets a leftover return booked first cover a later reduce', () => {
        const txns = [
            { ...roll, ackedKg: 0, id: 1, ts: 1, wkg: 30.14 },
            { ...roll, ackedKg: 0, id: 2, ts: 2, wkg: -30.14 }
        ];
        expect(pendingRollShortfalls(txns).size).toBe(0);
    });

    it('keeps rolls and godowns apart, and ignores items that are not rolls', () => {
        const txns = [
            { ...roll, id: 1, ts: 1, wkg: -54.1 },
            { ...roll, itemRef: 1803, ackedKg: 10, id: 2, ts: 2, wkg: -10 },
            { ...roll, location: 'BAGS GODOWN', ackedKg: 0, id: 3, ts: 3, wkg: -5, itype: 'D CUT BAG' }
        ];
        expect(pendingRollShortfalls(txns).size).toBe(0);
    });
});

describe('summariseRollActivity', () => {
    it('separates acknowledged stock, the queue and job issues', () => {
        const s = summariseRollActivity([
            { id: 1, ack: 1, wkg: 33.8, jobId: 0 },
            { id: 2, ack: 1, wkg: -33.8, jobId: 1105 },
            { id: 3, ack: 1, wkg: 32.22, jobId: 1105 },
            { id: 4, ack: 0, wkg: -32.22, jobId: 0 },
            { id: 5, ack: null, wkg: -33.8, jobId: 0 }
        ]);
        expect(s.ackedKg).toBeCloseTo(32.22);
        expect(s.pending.map((p) => p.id)).toEqual([4, 5]);
        expect(s.jobIssues.map((p) => p.id)).toEqual([2]);
    });
});

describe('rollsBelowZero', () => {
    it('lists only rolls under zero', () => {
        const rows = [
            { iid: 'a', itype: 'ROLL', avail: -30.24 },
            { iid: 'b', itype: 'ROLL', avail: 0 },
            { iid: 'c', itype: 'ROLL', avail: -0.0000001 },
            { iid: 'd', itype: 'D CUT BAG', avail: -5 }
        ];
        expect(rollsBelowZero(rows).map((r) => r.iid)).toEqual(['a']);
    });
});
