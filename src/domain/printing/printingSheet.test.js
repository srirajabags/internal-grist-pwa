import { describe, it, expect } from 'vitest';
import {
    kgsFor, bagsFor, sheetsFor, sameOrDifferent, plateAge, plateText, modelText, pressSize,
    rowOrder, printingSheet, sheetColumns, EXTRA
} from './printingSheet';
import { MACHINES, singlePress } from './printingMachines';

// Orders as Grist had them on 22 Dec, each on one of the office's paper lists.
const balaji = { // 116475 / 14694, single colour list row 3
    id: 14694, orderId: 116475, model: 'DCUT', material: 'NON-WOVEN', plate: 'PLATE', print: 'SINGLE COLOUR',
    designVersion: 'OLD', oldPlateAvailable: 'NO', qtyType: 'WEIGHT (KG)', qty: 60, bagW: '14', bagH: '20',
    bagGsm: '80', bagColour: '["IVORY"]', printingColour: '["BLACK"]', plateCount: 1, shop: 'Balaji Transports', factoryDate: 1797206400
};
const swathi = { // 116494 / 14731, 4 colour list row 4
    id: 14731, orderId: 116494, model: 'STITCHING', material: 'NON-WOVEN', plate: 'PLATE', print: 'MULTI COLOUR',
    designVersion: 'NEW', qtyType: 'PIECES', qty: 1000, bagW: '16', bagH: '18', sheetSize: '16x19',
    bagGsm: '110', printingColour: '["MULTI COLOUR"]', plateCount: 2, shop: 'Swathi Colours', factoryDate: 1797292800
};
const ambika = { // 116490 / 14728, stereo list row 1
    id: 14728, model: 'DCUT', material: 'PLASTIC', plate: 'STEREO', rollMaterial: 'PL LD',
    designVersion: 'OLD', oldPlateAvailable: 'YES', qtyType: 'WEIGHT (KG)', qty: 30, plateCount: 1
};

describe('kgsFor — the order plus 10% (user, 22 Dec 2026)', () => {
    it('lifts a weight order by the extra, as the paper lists do', () => {
        expect(EXTRA).toBe(0.1);
        expect(kgsFor(balaji)).toBe(66);
        expect(kgsFor({ ...balaji, qty: 15 })).toBe(16.5);
        // MHP Sweets went out at 160 for 150 kg; the user: always 10%.
        expect(kgsFor({ ...balaji, qty: 150 })).toBe(165);
    });

    it('names no weight for a pieces order', () => {
        expect(kgsFor(swathi)).toBeNull();
    });
});

describe('bagsFor — how many to print', () => {
    it('lifts a pieces order by the extra and rounds up', () => {
        expect(bagsFor(swathi)).toEqual({ count: 1100, approx: false });
        expect(bagsFor({ ...swathi, qty: 333 })).toEqual({ count: 367, approx: false });
    });

    it('counts whole kgs at the office rate, row for row with its sheets', () => {
        const bags = (model, bagW, bagH, qty) => bagsFor({ ...balaji, model, bagW, bagH, qty });
        expect(bags('DCUT', '14', '20', 60)).toEqual({ count: 2376, approx: false });
        // "DEC 16 TO 19", Duty 1 to 3.
        expect(bags('DCUT', '10', '14', 15).count).toBe(1104);
        expect(bags('DCUT', '10', '14', 10).count).toBe(759);
        expect(bags('DCUT', '12', '14', 20).count).toBe(1276);
        expect(bags('DCUT', '12', '16', 100).count).toBe(5720);
        expect(bags('DCUT', '12', '18', 10).count).toBe(484);
        expect(bags('DCUT', '14', '18', 15).count).toBe(608);
        expect(bags('DCUT', '16', '20', 30).count).toBe(1023);
        expect(bags('HANDLE', '14', '20', 10).count).toBe(418);
        expect(bags('HANDLE', '16', '18', 15).count).toBe(576);
        expect(bags('HANDLE', '16', '20', 35).count).toBe(1444);
    });

    it('works a size or cloth outside the chart out from the cloth, marked approximate', () => {
        const other = bagsFor({ ...balaji, bagW: '9', bagH: '11' });
        expect(other.approx).toBe(true);
        expect(other.count).toBeGreaterThan(1500);
        expect(bagsFor({ ...balaji, bagGsm: '60' }).approx).toBe(true);
    });
});

describe('sheetsFor — a front and a back to every stitched bag', () => {
    it('writes the sheets once per plate when the two sides differ', () => {
        // Swathi Colours on the 4 colour list: 1,100 and 1,100.
        expect(sheetsFor(swathi)).toEqual({ total: 2200, perPlate: 1100 });
        expect(sheetsFor({ ...swathi, plateCount: 1 })).toEqual({ total: 2200, perPlate: 2200 });
    });

    it('is blank for a bag that is not stitched', () => {
        expect(sheetsFor(balaji)).toBeNull();
    });
});

describe('plates — same is one, different is two (user, 22 Dec 2026)', () => {
    it('reads the plate count', () => {
        expect(sameOrDifferent(balaji)).toBe('SAME');
        expect(sameOrDifferent(swathi)).toBe('DIFFERENT');
        expect(sameOrDifferent({ plateCount: 0 })).toBe('');
    });

    it('calls a repeat with no plate left a new plate', () => {
        // Balaji is an OLD design with no plate available: the paper says "new PLATE".
        expect(plateAge(balaji)).toBe('NEW');
        expect(plateAge(ambika)).toBe('OLD');
        expect(plateText(balaji)).toBe('SAME NEW PLATE');
        expect(plateText(ambika)).toBe('SAME OLD STEREO');
    });
});

describe('what the row says', () => {
    it('names the model with its material, plastic by grade', () => {
        expect(modelText(balaji)).toBe('D CUT NW');
        expect(modelText(ambika)).toBe('D CUT LD');
    });

    it('sizes a stitched bag by its sheet', () => {
        expect(pressSize(swathi)).toBe('16x19');
        expect(pressSize(balaji)).toBe('14x20');
    });
});

describe('rowOrder — printing colour, bag type, size (user, 22 and 26 Dec 2026)', () => {
    const row = (id, ink, w, h) => ({ ...balaji, id, printingColour: `["${ink}"]`, bagW: String(w), bagH: String(h) });
    it('groups the ink, then sizes as numbers', () => {
        const rows = [row(1, 'MAGENTA', 10, 14), row(2, 'BLACK', 16, 20), row(3, 'BLACK', 9, 12), row(4, 'BLACK', 12, 18)];
        expect([...rows].sort(rowOrder).map((r) => r.id)).toEqual([3, 4, 2, 1]);
    });

    it('puts stitching, then handle, then d-cut inside an ink, before size', () => {
        const bag = (id, model, ink, w, h) => ({ ...row(id, ink, w, h), model });
        const rows = [bag(1, 'DCUT', 'BLACK', 9, 12), bag(2, 'HANDLE', 'BLACK', 16, 20), bag(3, 'HANDLE', 'BLACK', 14, 20),
            { ...bag(4, 'STITCHING', 'BLACK', 16, 18), sheetSize: '16x19' }, bag(5, 'STITCHING', 'RED', 10, 14)];
        expect(rows.sort(rowOrder).map((r) => r.id)).toEqual([4, 3, 2, 1, 5]);
    });
});

describe('printingSheet — the list for one press', () => {
    it('numbers the rows in order and totals them', () => {
        const sheet = printingSheet(singlePress(1), [{ ...balaji, id: 2, printingColour: '["RED"]' }, balaji], () => 36);
        expect(sheet.rows.map((r) => [r.no, r.subOrderId])).toEqual([[1, 14694], [2, 2]]);
        expect(sheet.totals).toEqual({ bags: 4752, kgs: 132, sheets: 0 });
        expect(sheet.from).toBe('14 Dec 2026');
    });

    it('lays out each press the way the office does', () => {
        const keys = (m) => sheetColumns(m).map((c) => c.key);
        expect(keys(MACHINES.PLASTIC)).not.toContain('bags');
        expect(keys(MACHINES.FOUR)).toContain('sheets');
        expect(keys(MACHINES.STEREO)).toEqual(expect.arrayContaining(['coverModel', 'sidepatty', 'handleColour']));
        expect(keys(singlePress(2))).toEqual(keys(MACHINES.DOUBLE));
        expect(keys(MACHINES.DOUBLE).slice(0, 4)).toEqual(['no', 'design', 'shop', 'orderId']);
    });

    // The first version copied the paper: Printed bags, Misprint, Sign and so on
    // as empty boxes to write in. No paper is used at all (user, 23 Dec 2026),
    // so a column the app cannot fill has no place on the list.
    it('has no blank columns to write in, on any press', () => {
        for (const m of [singlePress(1), ...Object.values(MACHINES)]) {
            const { columns, rows } = printingSheet(m, [balaji]);
            const unfilled = columns.map((c) => c.key).filter((k) => k !== 'design' && !(k in rows[0]));
            expect(unfilled, m).toEqual([]);
        }
    });
});
