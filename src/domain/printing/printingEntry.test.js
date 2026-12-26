import { describe, it, expect } from 'vitest';
import { entryFields, rowProblems, rowActions, isRowSaved, rowFromFigures, unsavedRows, canFinish, finishActions, enteredFigures } from './printingEntry';
import { MACHINES, singlePress } from './printingMachines';

const keys = (m) => entryFields(m).map((f) => f.key);

describe('entryFields — the boxes of each press\'s paper list, in the app (user, 22 Dec 2026)', () => {
    it('asks an offset press for bags, misprint and wastage', () => {
        expect(keys(singlePress(2))).toEqual(['printedBags', 'misprintKg', 'wastageKg']);
        expect(keys(MACHINES.DOUBLE)).toEqual(keys(MACHINES.THREE));
    });

    it('asks the 4 colour press for sheets and the bags counted from them', () => {
        expect(keys(MACHINES.FOUR)).toEqual(['sheetsPrinted', 'countingBags', 'misprintBags', 'misprintKg', 'wastageKg']);
    });

    it('asks plastic for kgs, and the stereo for rolls and billing kgs', () => {
        expect(keys(MACHINES.PLASTIC)).toEqual(['printedKg', 'misprintKg', 'wastageKg']);
        expect(keys(MACHINES.STEREO)).toEqual(['rollsUsed', 'returnRolls', 'billingKg', 'misprintKg']);
    });

    it('reads a Nov batch by its kind', () => {
        expect(keys('PLS SINGLE COLOUR')).toEqual(keys(MACHINES.PLASTIC));
    });
});

describe('rowProblems — every box filled, zero allowed, nothing printed not', () => {
    it('accepts a full row, zeros included', () => {
        expect(rowProblems(singlePress(1), { printedBags: '2376', misprintKg: '0', wastageKg: '0' })).toEqual([]);
    });

    it('names the box that is empty', () => {
        expect(rowProblems(singlePress(1), { printedBags: '500', misprintKg: '', wastageKg: '0' })).toEqual(['enter misprint kg (0 if none)']);
        expect(rowProblems(singlePress(1), undefined)).toHaveLength(3);
    });

    it('refuses part of a bag and a printed figure of 0', () => {
        expect(rowProblems(singlePress(1), { printedBags: '12.5', misprintKg: '0', wastageKg: '0' })).toEqual(['printed bags must be a whole number']);
        expect(rowProblems(singlePress(1), { printedBags: '0', misprintKg: '0', wastageKg: '0' })).toEqual(['printed bags cannot be 0 when the order was printed']);
    });
});

// The first version saved the whole ink at once, so a shop finished in the
// morning reached Grist only when the last one was done (user, 23 Dec 2026).
describe('saving shop by shop', () => {
    const saved = (id, bags, wastage) => ({ id, figures: { Printed_Count: bags, Misprint_Weight_Kg_: 0, Wastage_Weight_Kg_: wastage } });
    const untouched = (id) => ({ id, figures: { Printed_Count: 0, Misprint_Weight_Kg_: 0, Wastage_Weight_Kg_: 0 } });

    it('writes that shop only, and does not close the job', () => {
        const row = { sheetsPrinted: '2200', countingBags: '1080', misprintBags: '20', misprintKg: '0.4', wastageKg: '0.3' };
        expect(rowActions(MACHINES.FOUR, 70, row)).toEqual([
            ['UpdateRecord', 'Printing_Job_Outputs', 70, { Sheets_Printed: 2200, Printed_Count: 1080, Misprint_Bags: 20, Misprint_Weight_Kg_: 0.4, Wastage_Weight_Kg_: 0.3 }]
        ]);
    });

    it('does not take the zeros of an untouched Grist row for a saved one', () => {
        expect(isRowSaved(singlePress(1), saved(1, 660, 0))).toBe(true);
        expect(isRowSaved(singlePress(1), untouched(2))).toBe(false);
        expect(isRowSaved(singlePress(1), { id: 3 })).toBe(false);
    });

    it('reads a saved row back for correcting', () => {
        expect(rowFromFigures(singlePress(1), saved(1, 660, 0.1))).toEqual({ printedBags: '660', misprintKg: '0', wastageKg: '0.1' });
    });

    it('lets the ink be finished only when every shop is saved', () => {
        const job = { id: 8, outputs: [saved(1, 660, 0.1), untouched(2)] };
        expect(unsavedRows(singlePress(1), job).map((o) => o.id)).toEqual([2]);
        expect(canFinish(singlePress(1), job)).toBe(false);
        expect(canFinish(singlePress(1), { ...job, outputs: [saved(1, 660, 0.1), saved(2, 500, 0.2)] })).toBe(true);
        expect(canFinish(singlePress(1), { id: 9, outputs: [] })).toBe(false);
    });

    it('closes the job with the wastage of its shops and its own damaged plates', () => {
        const job = { id: 8, plates: [5], outputs: [saved(1, 660, 0.1), saved(2, 500, 0.2)] };
        expect(finishActions(singlePress(1), job, [5, 99])).toEqual([
            ['UpdateRecord', 'Printing_Jobs', 8, { Printing_Completed: true, Wastage_Weight_Kg_: 0.3, Damaged_Plates: ['L', 5] }]
        ]);
    });

    it('closes a stereo job, which has no wastage box, at 0', () => {
        const job = { id: 9, plates: [], outputs: [{ id: 80, figures: { Billing_Weight_Kg_: 33 } }] };
        expect(canFinish(MACHINES.STEREO, job)).toBe(true);
        expect(finishActions(MACHINES.STEREO, job)[0][3].Wastage_Weight_Kg_).toBe(0);
    });
});

describe('enteredFigures — what a finished row shows', () => {
    it('lists only the figures the press records that were filled in', () => {
        expect(enteredFigures(singlePress(1), { figures: { Printed_Count: 500, Misprint_Weight_Kg_: 0, Wastage_Weight_Kg_: null } }))
            .toEqual([{ label: 'Printed bags', value: 500 }, { label: 'Misprint kg', value: 0 }]);
    });
});
