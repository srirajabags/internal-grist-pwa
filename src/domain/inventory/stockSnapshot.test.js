import { describe, it, expect } from 'vitest';
import { snapshotTotals, snapshotCsv, rowQty } from './stockSnapshot';

const row = (over) => ({ location: 'ROLLS GODOWN', name: 'ROLL - NW REGULAR - RED - 80GSM (36)', itype: 'ROLL', mat: 'NW REGULAR', col: 'RED', gsm: '80', w: '36', h: '', avail: 0, bundles: 0, ...over });

describe('stock snapshot — the godowns totalled the way the Inventory page does', () => {
    it('adds kg across both godowns and keeps each godown\'s share', () => {
        const t = snapshotTotals([row({ avail: 100 }), row({ location: 'BAGS GODOWN', itype: 'DCUT BAG', name: 'DCUT BAG - NW REGULAR - RED - 80GSM (12x16)', w: '12', h: '16', avail: 20 })]);
        expect(t.kg).toBeCloseTo(120, 6);
        expect(t.byLocation['ROLLS GODOWN']).toBeCloseTo(100, 6);
        expect(t.byLocation['BAGS GODOWN']).toBeCloseTo(20, 6);
        expect(t.lines).toBe(2);
    });

    it('counts a below-zero line as nothing, as the page does', () => {
        expect(rowQty(row({ avail: -5 })).kg).toBe(0);
        expect(snapshotTotals([row({ avail: -5 }), row({ avail: 10 })]).kg).toBeCloseTo(10, 6);
    });

    it('totals handles in bundles and sheets one by one', () => {
        const handles = row({ location: 'BAGS GODOWN', itype: 'READYMADE HANDLE', name: 'READYMADE HANDLE - NW REGULAR - RED - 90GSM (2x13)', gsm: '90', w: '2', h: '13', bundles: 21 });
        const sheets = row({ location: 'BAGS GODOWN', itype: 'SHEET', name: 'SHEET - NW VIRGIN - WHITE - 110GSM (17x17)', gsm: '110', w: '17', h: '17', bundles: 1110 });
        const t = snapshotTotals([handles, sheets]);
        expect(t.bundles).toBe(21);
        expect(t.sheets).toBe(1110);
        expect(t.kg).toBeGreaterThan(0);
    });

    it('writes one CSV line per line with stock on it', () => {
        const csv = snapshotCsv([row({ avail: 12.5 }), row({ avail: 0 }), row({ col: 'RED, DARK', avail: 3 })]);
        const lines = csv.trim().split('\n');
        expect(lines).toHaveLength(3);
        expect(lines[0]).toMatch(/^Location,Item Code/);
        expect(lines[2]).toContain('"RED, DARK"');
    });
});
