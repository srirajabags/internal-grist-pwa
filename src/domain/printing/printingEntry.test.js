import { describe, it, expect } from 'vitest';
import { entryFields, autoFigures, rowPlates, plateStatusActions, rowProblems, rowActions, isRowSaved, rowFromFigures, unsavedRows, canFinish, finishActions, enteredFigures, dutyProgress, checkFields, checkProblems, checkFromFigures, checkActions, waitingCheck, canEnter, materialRows, keepMaterialActions, shopsInWorkOrder, jobsInWorkOrder, batchesInWorkOrder } from './printingEntry';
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
        const kg = ['printedKg'];
        expect(keys(singlePress(2), dcut)).toEqual(kg);
        expect(keys(MACHINES.DOUBLE, handle)).toEqual(kg);
        expect(keys(MACHINES.THREE, handle)).toEqual(kg);
        expect(keys(MACHINES.FOUR, dcut)).toEqual(kg);
        expect(keys(MACHINES.PLASTIC, plastic)).toEqual(kg);
        expect(keys('PLS SINGLE COLOUR', plastic)).toEqual(kg);
    });

    it('asks sheets for stitching: single, double and multi colour', () => {
        expect(keys(singlePress(1), stitching)).toEqual(['sheetsPrinted']);
        expect(keys(MACHINES.DOUBLE, stitching)).toEqual(['sheetsPrinted']);
        expect(keys(MACHINES.FOUR, stitching)).toEqual(['sheetsPrinted', 'countingBags']);
    });

    it('asks the stereo for rolls and billing kgs, and box bags for a count', () => {
        expect(keys(MACHINES.STEREO, plastic)).toEqual(['rollsUsed', 'returnRolls', 'billingKg']);
        expect(keys(MACHINES.SCREEN, boxBag)).toEqual(['printedBags']);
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
    it('accepts part kgs', () => {
        expect(rowProblems(singlePress(1), dcut, { printedKg: '16.5' })).toEqual([]);
    });

    it('names the box that is empty', () => {
        expect(rowProblems(singlePress(1), dcut, { printedKg: '' })).toEqual(['enter printed kg (0 if none)']);
        expect(rowProblems(singlePress(1), dcut, undefined)).toHaveLength(1);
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
        const row = { sheetsPrinted: '2200', countingBags: '1080' };
        expect(rowActions(MACHINES.FOUR, { id: 70, subOrders: [stitching] }, row)).toEqual([
            ['UpdateRecord', 'Printing_Job_Outputs', 70, { Sheets_Printed: 2200, Printed_Count: 1080, Printed_Weight_Kg_: 47.46 }]
        ]);
    });

    it('writes the bags worked out beside the kg typed', () => {
        expect(rowActions(singlePress(1), { id: 3, subOrders: [dcut] }, { printedKg: '16.5' })).toEqual([
            ['UpdateRecord', 'Printing_Job_Outputs', 3, { Printed_Weight_Kg_: 16.5, Printed_Count: 1104 }]
        ]);
    });

    it('does not take the zeros of an untouched Grist row for a saved one', () => {
        expect(isRowSaved(singlePress(1), saved(1, 660, 0))).toBe(true);
        expect(isRowSaved(singlePress(1), untouched(2))).toBe(false);
        expect(isRowSaved(singlePress(1), { id: 3 })).toBe(false);
    });

    it('reads a saved row back for correcting', () => {
        expect(rowFromFigures(singlePress(1), saved(1, 660, 0.1))).toEqual({ printedKg: '660' });
    });

    it('lets the ink be finished only when every shop is saved', () => {
        const job = { id: 8, outputs: [saved(1, 660, 0.1), untouched(2)] };
        expect(unsavedRows(singlePress(1), job).map((o) => o.id)).toEqual([2]);
        expect(canFinish(singlePress(1), job)).toBe(false);
        expect(canFinish(singlePress(1), { ...job, outputs: [saved(1, 660, 0.1), saved(2, 500, 0.2)] })).toBe(true);
        expect(canFinish(singlePress(1), { id: 9, outputs: [] })).toBe(false);
    });

    it('closes the job with its own damaged plates, leaving wastage to the checking area', () => {
        const job = { id: 8, plates: [5], outputs: [saved(1, 660, 0.1), saved(2, 500, 0.2)] };
        expect(finishActions(job, [5, 99])).toEqual([
            ['UpdateRecord', 'Printing_Jobs', 8, { Printing_Completed: true, Damaged_Plates: ['L', 5] }]
        ]);
    });
});

describe('enteredFigures — what a finished row shows', () => {
    it('lists only the figures the press records that were filled in', () => {
        expect(enteredFigures(singlePress(1), { subOrders: [dcut], figures: { Printed_Weight_Kg_: 10, Printed_Count: 690, Misprint_Weight_Kg_: 0, Wastage_Weight_Kg_: null } }))
            .toEqual([{ label: 'Printed kg', value: 10 }, { label: 'Bags', value: 690 }]);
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

// Three people, each once: materials, printing, checking (user, 26 Dec 2026).
describe('bags and sheets kept, then printed, then checked', () => {
    const press = singlePress(1);
    const out = (id, { kg = 0, kept = false, checked = false, wastage = 0 } = {}) => ({ id, subOrders: [dcut], materialsKept: kept, checked, figures: { Printed_Weight_Kg_: kg, Misprint_Weight_Kg_: 0, Wastage_Weight_Kg_: wastage } });
    const batch = { machine: press, date: Date.UTC(2026, 11, 26) / 1000 };

    it('opens a shop for the operator once its bags are kept, or if already saved', () => {
        expect(canEnter(press, out(1))).toBe(false);
        expect(canEnter(press, out(1, { kept: true }))).toBe(true);
        expect(canEnter(press, out(1, { kg: 5 }))).toBe(true);
    });

    it('lists the shops of ink jobs, not of model runs, and ticks only those given', () => {
        const jobs = [{ id: 1, outputs: [out(1), out(2)] }, { id: 2, modelDesign: 'M1', outputs: [out(3)] }];
        expect(materialRows({ jobs }).map((r) => r.out.id)).toEqual([1, 2]);
        expect(keepMaterialActions([2])).toEqual([['UpdateRecord', 'Printing_Job_Outputs', 2, { Materials_Kept: true }]]);
    });

    it('asks misprint and wastage, with misprint bags on the 4 colour press sheets', () => {
        expect(checkFields(press, stitching).map((f) => f.key)).toEqual(['misprintKg', 'wastageKg']);
        expect(checkFields(MACHINES.FOUR, stitching).map((f) => f.key)).toEqual(['misprintBags', 'misprintKg', 'wastageKg']);
        expect(checkProblems(press, dcut, { misprintKg: '0', wastageKg: '0' })).toEqual([]);
        expect(checkProblems(press, dcut, { misprintKg: '0' })).toEqual(['enter wastage kg (0 if none)']);
    });

    it('waits for printed shops not checked, never those of Nov batches', () => {
        const job = { completed: true, outputs: [out(1), out(2, { kg: 5 }), out(3, { kg: 5, checked: true })] };
        expect(waitingCheck(batch, { ...job, completed: false })).toEqual([]);
        expect(waitingCheck(batch, job).map((o) => o.id)).toEqual([2]);
        expect(waitingCheck({ ...batch, date: Date.UTC(2026, 10, 5) / 1000 }, job)).toEqual([]);
    });

    it('saves a shop once checked and keeps the job\'s wastage the sum of its checked shops', () => {
        const job = { id: 8, outputs: [out(1, { kg: 5 }), out(2, { kg: 5, checked: true, wastage: 0.2 }), out(3, { kg: 5, wastage: 9 })] };
        expect(checkActions(press, job, job.outputs[0], { misprintKg: '1.5', wastageKg: '0.1' })).toEqual([
            ['UpdateRecord', 'Printing_Job_Outputs', 1, { Misprint_Weight_Kg_: 1.5, Wastage_Weight_Kg_: 0.1, Checking_Done: true }],
            ['UpdateRecord', 'Printing_Jobs', 8, { Wastage_Weight_Kg_: 0.3 }]
        ]);
        expect(checkFromFigures(press, job.outputs[1])).toEqual({ misprintKg: '0', wastageKg: '0.2' });
    });
});

describe('running on top, completed at the bottom (user, 26 Dec 2026)', () => {
    const ids = (xs) => xs.map((x) => x.id);

    it('puts shops ready to print first, then those waiting for bags, then saved', () => {
        const out = (id, kg, materialsKept) => ({ id, materialsKept, subOrders: [dcut], figures: { Printed_Weight_Kg_: kg } });
        expect(ids(shopsInWorkOrder(singlePress(1), [out(1, 9, true), out(2, 0, false), out(3, 0, true), out(4, 0, true)]))).toEqual([3, 4, 2, 1]);
    });

    it('puts the colour being printed first and finished colours last', () => {
        expect(ids(jobsInWorkOrder([{ id: 1, started: true, completed: true }, { id: 2 }, { id: 3, started: true }]))).toEqual([3, 2, 1]);
    });

    it('puts printing batches first and closed ones last', () => {
        const jobs = [{ started: true }];
        expect(ids(batchesInWorkOrder([{ id: 1, platesReturned: true, jobs }, { id: 2, jobs }, { id: 3, platesCollected: true, jobs }, { id: 4, platesCollected: true, jobs: [{}] }]))).toEqual([3, 4, 2, 1]);
    });
});
