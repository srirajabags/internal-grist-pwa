// What the operator enters in the app (user, 22 Dec 2026: "the operators should
// able to enter the values in the grist app only"), one row per order -- the
// rows of the printing list -- with the boxes the office's paper list had for
// that press. Each row is saved on its own as that shop is finished (user,
// 23 Dec 2026: "it should be saved shop by shop"); the ink job is closed after,
// once every row is saved.
//
//   single / double / 3 colour   printed bags, misprint kg, wastage kg
//   4 colour (stitching sheets)  sheets printed, counting bags, misprint bags,
//                                misprint kg, wastage kg
//   plastic single               kgs printed, misprint kg, wastage kg
//   8 colour stereo              rolls used, return rolls, kgs for billing,
//                                misprint kg
//
// Every box must be filled: zero is a real answer, blank is not. The figure that
// says something was printed (bags, sheets, kgs, kgs for billing) cannot be 0.
// The job keeps one wastage figure too -- the sum of its rows -- because the
// production side reads it there.

import { machineKind, MACHINES } from './printingMachines.js';
import { OUTPUTS_TABLE, JOBS_TABLE } from './printingJobs.js';

const F = {
    printedBags: { key: 'printedBags', label: 'Printed bags', column: 'Printed_Count', kind: 'count', main: true },
    printedKg: { key: 'printedKg', label: 'Kgs printed', column: 'Printed_Weight_Kg_', kind: 'kg', main: true },
    sheetsPrinted: { key: 'sheetsPrinted', label: 'Sheets printed', column: 'Sheets_Printed', kind: 'count', main: true },
    countingBags: { key: 'countingBags', label: 'Counting bags', column: 'Printed_Count', kind: 'count' },
    misprintBags: { key: 'misprintBags', label: 'Misprint bags', column: 'Misprint_Bags', kind: 'count' },
    rollsUsed: { key: 'rollsUsed', label: 'Rolls used', column: 'Rolls_Used', kind: 'count' },
    returnRolls: { key: 'returnRolls', label: 'Return rolls', column: 'Return_Rolls', kind: 'count' },
    billingKg: { key: 'billingKg', label: 'Kgs for billing', column: 'Billing_Weight_Kg_', kind: 'kg', main: true },
    misprintKg: { key: 'misprintKg', label: 'Misprint kg', column: 'Misprint_Weight_Kg_', kind: 'kg' },
    wastageKg: { key: 'wastageKg', label: 'Wastage kg', column: 'Wastage_Weight_Kg_', kind: 'kg' }
};

const OFFSET = [F.printedBags, F.misprintKg, F.wastageKg];
const FIELDS = {
    [MACHINES.SINGLE]: OFFSET,
    [MACHINES.DOUBLE]: OFFSET,
    [MACHINES.THREE]: OFFSET,
    [MACHINES.SCREEN]: OFFSET,
    [MACHINES.FOUR]: [F.sheetsPrinted, F.countingBags, F.misprintBags, F.misprintKg, F.wastageKg],
    [MACHINES.PLASTIC]: [F.printedKg, F.misprintKg, F.wastageKg],
    [MACHINES.STEREO]: [F.rollsUsed, F.returnRolls, F.billingKg, F.misprintKg]
};

export const entryFields = (machine) => FIELDS[machineKind(machine)] || OFFSET;

// The columns on Printing_Job_Outputs these need that Nov's tables did not have.
// Added to Grist only with the user's approval (scripts/add-printing-entry-columns.mjs).
export const NEW_OUTPUT_COLUMNS = [
    ['Wastage_Weight_Kg_', 'Numeric', 'Wastage (kg)'],
    ['Sheets_Printed', 'Int', 'Sheets printed'],
    ['Misprint_Bags', 'Int', 'Misprint bags'],
    ['Rolls_Used', 'Int', 'Rolls used'],
    ['Return_Rolls', 'Int', 'Return rolls'],
    ['Billing_Weight_Kg_', 'Numeric', 'Kgs for billing']
];

const blank = (v) => v === '' || v == null || String(v).trim() === '';

const fieldProblem = (field, raw) => {
    if (blank(raw)) return `enter ${field.label.toLowerCase()} (0 if none)`;
    const v = Number(raw);
    if (!Number.isFinite(v) || v < 0) return `${field.label.toLowerCase()} must be a number`;
    if (field.kind === 'count' && !Number.isInteger(v)) return `${field.label.toLowerCase()} must be a whole number`;
    if (field.main && v === 0) return `${field.label.toLowerCase()} cannot be 0 when the order was printed`;
    return null;
};

// The problems with one row as typed: { [fieldKey]: text }.
export const rowProblems = (machine, row) => entryFields(machine)
    .map((f) => fieldProblem(f, row?.[f.key]))
    .filter(Boolean);

// One shop's figures, saved on their own. Two boxes never share a column on one
// press (counting bags is the 4 colour press's printed count).
export const rowActions = (machine, outputId, row) => [
    ['UpdateRecord', OUTPUTS_TABLE, outputId, Object.fromEntries(entryFields(machine).map((f) => [f.column, Number(row[f.key])]))]
];

// Whether a row has been saved. Grist gives an untouched number column 0, so
// only the main figure can tell: a saved one is never 0 (fieldProblem).
export const isRowSaved = (machine, out) => entryFields(machine)
    .filter((f) => f.main)
    .every((f) => Number(out?.figures?.[f.column]) > 0);

// A saved row's figures as typed text, for correcting it.
export const rowFromFigures = (machine, out) => Object.fromEntries(entryFields(machine)
    .map((f) => [f.key, blank(out?.figures?.[f.column]) ? '' : String(out.figures[f.column])]));

export const unsavedRows = (machine, job) => (job?.outputs || []).filter((out) => !isRowSaved(machine, out));

// The ink job can be closed when it has rows and every one is saved.
export const canFinish = (machine, job) => Boolean(job?.outputs?.length) && unsavedRows(machine, job).length === 0;

// Closing the ink job: its wastage is the sum of the saved rows. The rows
// themselves are not written again.
export const finishActions = (machine, job, damaged = []) => {
    const wastage = (job.outputs || []).reduce((t, out) => t + (Number(out.figures?.Wastage_Weight_Kg_) || 0), 0);
    return [['UpdateRecord', JOBS_TABLE, job.id, {
        Printing_Completed: true,
        Wastage_Weight_Kg_: Math.round(wastage * 1000) / 1000,
        Damaged_Plates: ['L', ...damaged.filter((id) => (job.plates || []).includes(id))]
    }]];
};

// What a saved row reported, read back off the output for the screen.
export const enteredFigures = (machine, out) => entryFields(machine)
    .map((f) => ({ label: f.label, value: out?.figures?.[f.column] }))
    .filter((x) => x.value !== null && x.value !== undefined && x.value !== '');
