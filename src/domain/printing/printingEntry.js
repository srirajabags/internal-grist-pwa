// What the operator enters in the app (user, 22 Dec 2026: "the operators should
// able to enter the values in the grist app only"), one row per order -- the
// rows of the printing list -- with the boxes the office's paper list had for
// that press. Each row is saved on its own as that shop is finished (user,
// 23 Dec 2026: "it should be saved shop by shop"); the ink job is closed after,
// once every row is saved.
//
// What is asked follows the kind of bag, since that is what the operator can
// weigh or count; the other figure is worked out (user, 26 Dec 2026):
//
//   d-cut, handle, plastic   printed kg      -> bags worked out
//   stitching, any colours   sheets printed  -> kg worked out (and bags, two
//                                               sheets each)
//   dark box bags            printed bags, being ready bags counted out
//
// Two presses record more, as their paper lists did: the 4 colour press counts
// the bags of its stitching sheets, and the 8 colour stereo its rolls used,
// return rolls and kgs for billing.
//
// Three people touch a shop's row, each once (user, 26 Dec 2026):
//
//   material collector   keeps its bags or sheets, and its plate, at the press
//   operator             the printed quantity, once those are there
//   checking area        misprint and wastage, once the whole colour is printed
//
// Only the list maker and supervisors can correct what was saved.
//
// Every box must be filled: zero is a real answer, blank is not. The figure that
// says something was printed (bags, sheets, kgs, kgs for billing) cannot be 0.
// The job keeps one wastage figure too -- the sum of its rows -- because the
// production side reads it there.

import { machineKind, MACHINES } from './printingMachines.js';
import { OUTPUTS_TABLE, JOBS_TABLE, batchStage } from './printingJobs.js';
import { platesForSubOrder } from './printingPlates.js';
import { bagsFromKg, kgFromSheets, SHEETS_PER_BAG } from './printingSheet.js';

const F = {
    printedBags: { key: 'printedBags', label: 'Printed bags', column: 'Printed_Count', kind: 'count', main: true },
    printedKg: { key: 'printedKg', label: 'Printed kg', column: 'Printed_Weight_Kg_', kind: 'kg', main: true },
    sheetsPrinted: { key: 'sheetsPrinted', label: 'Sheets printed', column: 'Sheets_Printed', kind: 'count', main: true },
    countingBags: { key: 'countingBags', label: 'Counting bags', column: 'Printed_Count', kind: 'count' },
    misprintBags: { key: 'misprintBags', label: 'Misprint bags', column: 'Misprint_Bags', kind: 'count' },
    rollsUsed: { key: 'rollsUsed', label: 'Rolls used', column: 'Rolls_Used', kind: 'count' },
    returnRolls: { key: 'returnRolls', label: 'Return rolls', column: 'Return_Rolls', kind: 'count' },
    billingKg: { key: 'billingKg', label: 'Kgs for billing', column: 'Billing_Weight_Kg_', kind: 'kg', main: true },
    misprintKg: { key: 'misprintKg', label: 'Misprint kg', column: 'Misprint_Weight_Kg_', kind: 'kg' },
    wastageKg: { key: 'wastageKg', label: 'Wastage kg', column: 'Wastage_Weight_Kg_', kind: 'kg' }
};

const BAGS = [F.printedBags];
const KGS = [F.printedKg];
const SHEETS = [F.sheetsPrinted];
const COUNTED_SHEETS = [F.sheetsPrinted, F.countingBags];
const ROLLS = [F.rollsUsed, F.returnRolls, F.billingKg];

const norm = (v) => String(v ?? '').trim().toUpperCase();

export const entryFields = (machine, so) => {
    const kind = machineKind(machine);
    if (kind === MACHINES.STEREO) return ROLLS;
    const model = norm(so?.model);
    if (model === 'BOX BAG') return BAGS;
    if (model === 'STITCHING') return kind === MACHINES.FOUR ? COUNTED_SHEETS : SHEETS;
    return KGS;
};

// What the checking area enters once the shop is printed.
export const checkFields = (machine, so) => (norm(so?.model) === 'STITCHING' && machineKind(machine) === MACHINES.FOUR
    ? [F.misprintBags, F.misprintKg, F.wastageKg]
    : [F.misprintKg, F.wastageKg]);

// An output is one order's row; one from Nov can hold more, and goes by its first.
const orderOf = (out) => out?.subOrders?.[0];
const fieldsOf = (machine, out) => entryFields(machine, orderOf(out));

// The figures worked out from what was typed: [{ label, column, value, approx }].
// `value` is null until the box they come from is filled, or when the order lacks
// the size or GSM to work it out.
export const autoFigures = (machine, so, row) => {
    const keys = entryFields(machine, so).map((f) => f.key);
    if (keys.includes('sheetsPrinted')) {
        const sheets = Number(row?.sheetsPrinted) || 0;
        const auto = [{ label: 'Kg', column: 'Printed_Weight_Kg_', value: kgFromSheets(so, sheets), approx: false }];
        if (!keys.includes('countingBags')) {
            auto.push({ label: 'Bags', column: 'Printed_Count', value: Math.floor(sheets / SHEETS_PER_BAG) || null, approx: false });
        }
        return auto;
    }
    const from = ['printedKg', 'billingKg'].find((k) => keys.includes(k));
    if (!from) return [];
    const bags = bagsFromKg(so, row?.[from]);
    return [{ label: 'Bags', column: 'Printed_Count', value: bags?.count ?? null, approx: Boolean(bags?.approx) }];
};

// The columns on Printing_Job_Outputs these need that Nov's tables did not have.
// Added to Grist only with the user's approval (scripts/add-printing-entry-columns.mjs).
export const NEW_OUTPUT_COLUMNS = [
    ['Wastage_Weight_Kg_', 'Numeric', 'Wastage (kg)'],
    ['Sheets_Printed', 'Int', 'Sheets printed'],
    ['Misprint_Bags', 'Int', 'Misprint bags'],
    ['Rolls_Used', 'Int', 'Rolls used'],
    ['Return_Rolls', 'Int', 'Return rolls'],
    ['Billing_Weight_Kg_', 'Numeric', 'Kgs for billing'],
    // Said by the material collector and the checking area (user, 26 Dec 2026).
    ['Materials_Kept', 'Bool', 'Bags/sheets kept at printing area'],
    ['Checking_Done', 'Bool', 'Checking done'],
    // Why the shop went back to wait for the next list (printingJobs.PENDING).
    ['Pending_Reason', 'Text', 'Pending reason']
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
const problemsIn = (fields, row) => fields.map((f) => fieldProblem(f, row?.[f.key])).filter(Boolean);
export const rowProblems = (machine, so, row) => problemsIn(entryFields(machine, so), row);
export const checkProblems = (machine, so, row) => problemsIn(checkFields(machine, so), row);

// One shop's figures, saved on their own, typed and worked out together. No two
// share a column (counting bags is the 4 colour press's printed count). A figure
// that cannot be worked out is saved as 0, so a correction leaves no old one.
export const rowActions = (machine, out, row) => [
    ['UpdateRecord', OUTPUTS_TABLE, out.id, Object.fromEntries([
        ...fieldsOf(machine, out).map((f) => [f.column, Number(row[f.key])]),
        ...autoFigures(machine, orderOf(out), row).map((f) => [f.column, f.value ?? 0])
    ])]
];

// The plates a shop's row was printed with, for its plate status (user, 26 Dec
// 2026: the operator says it is damaged while entering the figures). Only plates
// the job was given; two orders can share one, and then share its status.
export const rowPlates = (job, out, plates) => {
    const ids = new Set(job?.plates || []);
    const own = (out?.subOrders || []).flatMap((so) => platesForSubOrder(so, plates)).filter((p) => ids.has(p.id));
    return [...new Map(own.map((p) => [p.id, p])).values()];
};

// The job's damaged plates, written with the shop that reported a change. They
// are retired when the plates go back (returnPlan).
export const plateStatusActions = (job, damaged) => {
    const now = [...new Set(damaged)].filter((id) => (job?.plates || []).includes(id)).sort((a, b) => a - b);
    const before = [...(job?.damagedPlates || [])].sort((a, b) => a - b);
    return now.join() === before.join() ? [] : [['UpdateRecord', JOBS_TABLE, job.id, { Damaged_Plates: ['L', ...now] }]];
};

// Whether a row has been saved. Grist gives an untouched number column 0, so
// only the main figure can tell: a saved one is never 0 (fieldProblem).
export const isRowSaved = (machine, out) => fieldsOf(machine, out)
    .filter((f) => f.main)
    .every((f) => Number(out?.figures?.[f.column]) > 0);

// A saved row's figures as typed text, for correcting it.
const typedFrom = (fields, out) => Object.fromEntries(fields
    .map((f) => [f.key, blank(out?.figures?.[f.column]) ? '' : String(out.figures[f.column])]));
export const rowFromFigures = (machine, out) => typedFrom(fieldsOf(machine, out), out);
export const checkFromFigures = (machine, out) => typedFrom(checkFields(machine, orderOf(out)), out);

// The operator's boxes open once the bags or sheets are at the press.
export const canEnter = (machine, out) => Boolean(out?.materialsKept) || isRowSaved(machine, out);

// What is running comes first and what is finished goes last, on every printing
// screen (user, 26 Dec 2026); within each, the list's own order stays.
const byRank = (rank) => (list) => [...(list || [])].sort((a, b) => rank(a) - rank(b));
export const shopsInWorkOrder = (machine, outputs) =>
    byRank((out) => (isRowSaved(machine, out) ? 2 : out.materialsKept ? 0 : 1))(outputs);
export const jobsInWorkOrder = byRank((job) => (job.completed ? 2 : job.started ? 0 : 1));
const STAGE_ORDER = ['PRINTING', 'READY', 'PLATES TO COLLECT', 'PLATES TO RETURN', 'CLOSED'];
export const batchesInWorkOrder = byRank((batch) => STAGE_ORDER.indexOf(batchStage(batch)));

// The rows still waiting for their bags or sheets, over a batch's ink jobs.
export const materialRows = (batch) => (batch?.jobs || []).filter((j) => !j.modelDesign)
    .flatMap((job) => job.outputs.map((out) => ({ job, out })));
export const keepMaterialActions = (outputIds) => outputIds.map((id) => ['UpdateRecord', OUTPUTS_TABLE, id, { Materials_Kept: true }]);

// Batches finished before the checking area had a screen (Nov 2026) were entered
// whole by the operator, so nothing of theirs waits to be checked.
const CHECKING_FROM = Date.UTC(2026, 11, 1) / 1000;
// Checking comes at the end: once every shop of the colour is printed and the
// colour finished (user, 28 Dec 2026).
export const waitingCheck = (batch, job) => (job?.modelDesign || !job?.completed || Number(batch?.date) < CHECKING_FROM ? []
    : (job?.outputs || []).filter((out) => isRowSaved(batch.machine, out) && !out.checked));

// One shop's misprint and wastage. The job's wastage is the sum of its shops',
// kept in step here because the production side reads it on the job.
export const checkActions = (machine, job, out, row) => {
    const fields = checkFields(machine, orderOf(out));
    const wastage = (job.outputs || []).filter((o) => o.id !== out.id && o.checked)
        .reduce((t, o) => t + (Number(o.figures?.Wastage_Weight_Kg_) || 0), Number(row.wastageKg));
    return [
        ['UpdateRecord', OUTPUTS_TABLE, out.id, { ...Object.fromEntries(fields.map((f) => [f.column, Number(row[f.key])])), Checking_Done: true }],
        ['UpdateRecord', JOBS_TABLE, job.id, { Wastage_Weight_Kg_: Math.round(wastage * 1000) / 1000 }]
    ];
};

export const unsavedRows = (machine, job) => (job?.outputs || []).filter((out) => !isRowSaved(machine, out));

// The ink job can be closed when it has rows and every one is saved.
export const canFinish = (machine, job) => Boolean(job?.outputs?.length) && unsavedRows(machine, job).length === 0;

// Closing the ink job. Its wastage comes from the checking area (checkActions),
// before or after this.
export const finishActions = (job, damaged = []) => [['UpdateRecord', JOBS_TABLE, job.id, {
    Printing_Completed: true,
    Damaged_Plates: ['L', ...damaged.filter((id) => (job.plates || []).includes(id))]
}]];

// What a saved row reported, read back off the output for the screen.
export const enteredFigures = (machine, out) => [
    ...fieldsOf(machine, out),
    ...autoFigures(machine, orderOf(out), {}).filter((f) => Number(out?.figures?.[f.column]) > 0),
    ...checkFields(machine, orderOf(out)).filter((f) => out?.checked || Number(out?.figures?.[f.column]) > 0)
]
    .map((f) => ({ label: f.label, value: out?.figures?.[f.column] }))
    .filter((x) => x.value !== null && x.value !== undefined && x.value !== '');

// The least a single colour operator prints in an 8 hour duty (user, 26 Dec
// 2026). The other presses have no figure yet, so they show their kgs alone.
export const DUTY_MIN_KG = 270;
const dutyMinimum = (machine) => (machineKind(machine) === MACHINES.SINGLE ? DUTY_MIN_KG : 0);

// Good kgs only: typed for a weighed bag, worked out for sheets, billed on the
// stereo. Misprint and wastage do not count towards a duty.
const printedKgOf = (machine, out) => Number(out?.figures?.[machineKind(machine) === MACHINES.STEREO ? 'Billing_Weight_Kg_' : 'Printed_Weight_Kg_']) || 0;

// The kgs completed in a batch and how many are left to the duty's minimum. A
// guide for the operator, over the whole batch: when each shop was saved is not
// recorded, by the user's choice (26 Dec 2026).
export const dutyProgress = (machine, batch) => {
    const saved = batch.jobs.filter((j) => !j.modelDesign).flatMap((j) => j.outputs).filter((o) => isRowSaved(machine, o));
    const printed = Math.round(saved.reduce((t, o) => t + printedKgOf(machine, o), 0) * 100) / 100;
    const target = dutyMinimum(machine);
    return { printed, target, left: Math.max(0, Math.round((target - printed) * 100) / 100), reached: target > 0 && printed >= target };
};
