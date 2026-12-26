import { describe, it, expect } from 'vitest';
import { entryFields, autoFigures, rowPlates, plateStatusActions, rowProblems, rowActions, isRowSaved, rowFromFigures, unsavedRows, canFinish, finishActions, enteredFigures, dutyProgress } from './printingEntry';
import { MACHINES, singlePress } from './printingMachines';

const cloth = { material: 'NON-WOVEN', bagGsm: '80' };
const dcut = { ...cloth, id: 1, model: 'DCUT', bagW: '10', bagH: '14' };
const handle = { ...cloth, id: 2, model: 'HANDLE', bagW: '16', bagH: '18' };
const stitching = { id: 3, model: 'STITCHING', material: 'NON-WOVEN', bagW: '16', bagH: '18', sheetSize: '16x19', bagGsm: '110' };
const plastic = { id: 4, model: 'DCUT', material: 'PLASTIC', bagW: '10', bagH: '14', bagGsm: '200' };
const boxBag = { id: 5, model: 'BOX BAG', material: 'BOPP LAMINATED', bagW: '16', bagH: '16', bagGsm: '110' };

const keys = (m, so) => entryFields(m, so).map((f) => f.key);

describe('entryFields — asked by the kind of bag (user, 26 Dec 2026)', () => {
    it('asks kg for d-cut, handle and plastic, on any press', () => {
        const kg = ['printedKg', 'misprintKg', 'wastageKg'];
        expect(keys(singlePress(2), dcut)).toEqual(kg);
        expect(keys(MACHINES.DOUBLE, handle)).toEqual(kg);
        expect(keys(MACHINES.THREE, handle)).toEqual(kg);
        expect(keys(MACHINES.FOUR, dcut)).toEqual(kg);
        expect(keys(MACHINES.PLASTIC, plastic)).toEqual(kg);
        expect(keys('PLS SINGLE COLOUR', plastic)).toEqual(kg);
    });

    it('asks sheets for stitching: single, double and multi colour', () => {
        expect(keys(singlePress(1), stitching)).toEqual(['sheetsPrinted', 'misprintKg', 'wastageKg']);
        expect(keys(MACHINES.DOUBLE, stitching)).toEqual(['sheetsPrinted', 'misprintKg', 'wastageKg']);
        expect(keys(MACHINES.FOUR, stitching)).toEqual(['sheetsPrinted', 'countingBags', 'misprintBags', 'misprintKg', 'wastageKg']);
    });

    it('asks the stereo for rolls and billing kgs, and box bags for a count', () => {
        expect(keys(MACHINES.STEREO, plastic)).toEqual(['rollsUsed', 'returnRolls', 'billingKg', 'misprintKg']);
        expect(keys(MACHINES.SCREEN, boxBag)).toEqual(['printedBags', 'misprintKg', 'wastageKg']);
    });
});

describe('autoFigures — the figure not typed is worked out (user, 26 Dec 2026)', () => {
    const auto = (m, so, row) => Object.fromEntries(autoFigures(m, so, row).map((f) => [f.column, f.value]));

    it('gives the bags of a weight, at the rate the list was made with', () => {
        // JSR 116411: 16.5 kg on the list is 1,104 bags.
        expect(autoFigures(singlePress(1), dcut, { printedKg: '16.5' })).toEqual([{ label: 'Bags', column: 'Printed_Count', value: 1104, approx: false }]);
        expect(auto(singlePress(1), handle, { printedKg: '22' })).toEqual({ Printed_Count: 792 });
    });

    it('marks a size outside the chart as approximate', () => {
        const [bags] = autoFigures(MACHINES.PLASTIC, plastic, { printedKg: '11' });
        expect(bags.approx).toBe(true);
        expect(bags.value).toBeGreaterThan(0);
    });

    it('gives the kg of a count of sheets, and two sheets to a bag', () => {
        // 16 x 19 in at 110 GSM is 21.57 g: 440 sheets are 9.49 kg.
        expect(auto(singlePress(1), stitching, { sheetsPrinted: '440' })).toEqual({ Printed_Weight_Kg_: 9.49, Printed_Count: 220 });
    });

    it('leaves the 4 colour press its own count of bags', () => {
        expect(auto(MACHINES.FOUR, stitching, { sheetsPrinted: '440' })).toEqual({ Printed_Weight_Kg_: 9.49 });
    });

    it('has nothing to show before the box is filled, or with no size to go by', () => {
        expect(auto(singlePress(1), dcut, undefined)).toEqual({ Printed_Count: null });
        expect(auto(singlePress(1), { ...stitching, sheetSize: '' }, { sheetsPrinted: '440' }).Printed_Weight_Kg_).toBeNull();
    });
});

describe('rowProblems — every box filled, zero allowed, nothing printed not', () => {
    it('accepts a full row, zeros and part kgs included', () => {
        expect(rowProblems(singlePress(1), dcut, { printedKg: '16.5', misprintKg: '0', wastageKg: '0' })).toEqual([]);
    });

    it('names the box that is empty', () => {
        expect(rowProblems(singlePress(1), dcut, { printedKg: '16', misprintKg: '', wastageKg: '0' })).toEqual(['enter misprint kg (0 if none)']);
        expect(rowProblems(singlePress(1), dcut, undefined)).toHaveLength(3);
    });

    it('refuses part of a sheet and a printed figure of 0', () => {
        expect(rowProblems(singlePress(1), stitching, { sheetsPrinted: '12.5', misprintKg: '0', wastageKg: '0' })).toEqual(['sheets printed must be a whole number']);
        expect(rowProblems(singlePress(1), dcut, { printedKg: '0', misprintKg: '0', wastageKg: '0' })).toEqual(['printed kg cannot be 0 when the order was printed']);
    });
});

// The first version saved the whole ink at once, so a shop finished in the
// morning reached Grist only when the last one was done (user, 23 Dec 2026).
describe('saving shop by shop', () => {
    const saved = (id, kg, wastage) => ({ id, subOrders: [dcut], figures: { Printed_Weight_Kg_: kg, Printed_Count: 690, Misprint_Weight_Kg_: 0, Wastage_Weight_Kg_: wastage } });
    const untouched = (id) => ({ id, subOrders: [dcut], figures: { Printed_Weight_Kg_: 0, Printed_Count: 0, Misprint_Weight_Kg_: 0, Wastage_Weight_Kg_: 0 } });

    it('writes that shop only, and does not close the job', () => {
        const row = { sheetsPrinted: '2200', countingBags: '1080', misprintBags: '20', misprintKg: '0.4', wastageKg: '0.3' };
        expect(rowActions(MACHINES.FOUR, { id: 70, subOrders: [stitching] }, row)).toEqual([
            ['UpdateRecord', 'Printing_Job_Outputs', 70, { Sheets_Printed: 2200, Printed_Count: 1080, Misprint_Bags: 20, Misprint_Weight_Kg_: 0.4, Wastage_Weight_Kg_: 0.3, Printed_Weight_Kg_: 47.46 }]
        ]);
    });

    it('writes the bags worked out beside the kg typed', () => {
        expect(rowActions(singlePress(1), { id: 3, subOrders: [dcut] }, { printedKg: '16.5', misprintKg: '0.2', wastageKg: '0' })).toEqual([
            ['UpdateRecord', 'Printing_Job_Outputs', 3, { Printed_Weight_Kg_: 16.5, Misprint_Weight_Kg_: 0.2, Wastage_Weight_Kg_: 0, Printed_Count: 1104 }]
        ]);
    });

    it('does not take the zeros of an untouched Grist row for a saved one', () => {
        expect(isRowSaved(singlePress(1), saved(1, 660, 0))).toBe(true);
        expect(isRowSaved(singlePress(1), untouched(2))).toBe(false);
        expect(isRowSaved(singlePress(1), { id: 3 })).toBe(false);
    });

    it('reads a saved row back for correcting', () => {
        expect(rowFromFigures(singlePress(1), saved(1, 660, 0.1))).toEqual({ printedKg: '660', misprintKg: '0', wastageKg: '0.1' });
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
        expect(enteredFigures(singlePress(1), { subOrders: [dcut], figures: { Printed_Weight_Kg_: 10, Printed_Count: 690, Misprint_Weight_Kg_: 0, Wastage_Weight_Kg_: null } }))
            .toEqual([{ label: 'Printed kg', value: 10 }, { label: 'Misprint kg', value: 0 }, { label: 'Bags', value: 690 }]);
    });
});

describe('dutyProgress — kgs completed against the 270 kg of a duty (user, 26 Dec 2026)', () => {
    const row = (id, kg) => ({ id, subOrders: [dcut], figures: { Printed_Weight_Kg_: kg, Misprint_Weight_Kg_: 5, Wastage_Weight_Kg_: 5 } });
    const batch = (...jobs) => ({ jobs: jobs.map((outputs, id) => ({ id, outputs })) });

    it('adds up the good kgs of every colour, not misprint or wastage', () => {
        expect(dutyProgress(singlePress(1), batch([row(1, 100), row(2, 0)], [row(3, 50.5)]))).toEqual({ printed: 150.5, target: 270, left: 119.5, reached: false });
    });

    it('is reached at 270', () => {
        expect(dutyProgress(singlePress(3), batch([row(1, 270)]))).toEqual({ printed: 270, target: 270, left: 0, reached: true });
    });

    it('sets no minimum for a press the user has given none for', () => {
        expect(dutyProgress(MACHINES.PLASTIC, batch([{ ...row(1, 40), subOrders: [plastic] }]))).toMatchObject({ printed: 40, target: 0, reached: false });
    });
});

describe('plate status — said shop by shop with the figures (user, 26 Dec 2026)', () => {
    const plate = (id, sourceSubOrder) => ({ id, designId: id, sourceSubOrder, status: 'ISSUED' });
    const plates = [plate(5, 1), plate(6, 2), plate(7, 1)];
    const job = { id: 8, plates: [5, 6], damagedPlates: [6] };

    it('asks a shop about its own plates, of those the job was given', () => {
        expect(rowPlates(job, { subOrders: [dcut] }, plates).map((p) => p.id)).toEqual([5]);
        expect(rowPlates(job, { subOrders: [handle] }, plates).map((p) => p.id)).toEqual([6]);
    });

    it('writes the job\'s damaged plates only when they changed', () => {
        expect(plateStatusActions(job, [6])).toEqual([]);
        expect(plateStatusActions(job, [6, 5, 99])).toEqual([['UpdateRecord', 'Printing_Jobs', 8, { Damaged_Plates: ['L', 5, 6] }]]);
        expect(plateStatusActions(job, [])).toEqual([['UpdateRecord', 'Printing_Jobs', 8, { Damaged_Plates: ['L'] }]]);
    });
});
