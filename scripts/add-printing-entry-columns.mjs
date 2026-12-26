// Gets Grist ready for the printing lists: the figure columns the operators fill
// in (printingEntry.NEW_OUTPUT_COLUMNS) and the 9 press names as choices on
// Printing_Job_Batches.Machine. The Nov names stay, because old batches use them.
//
//   GRIST_API_KEY=... node scripts/add-printing-entry-columns.mjs <docId> [--apply]
//
// Without --apply it only says what it would do. Safe to run twice. The doc id
// has no default: run it on a copy first (a failed schema change on 17 Dec 2026
// blocked every other one until the doc was reloaded).
import { NEW_OUTPUT_COLUMNS } from '../src/domain/printing/printingEntry.js';
import { MACHINE_LIST } from '../src/domain/printing/printingMachines.js';
import { OUTPUTS_TABLE, BATCHES_TABLE } from '../src/domain/printing/printingJobs.js';

const [docId, flag] = process.argv.slice(2);
if (!docId || !process.env.GRIST_API_KEY) { console.error('usage: GRIST_API_KEY=... node add-printing-entry-columns.mjs <docId> [--apply]'); process.exit(1); }
const base = `https://grist.srirajabags.in/api/docs/${docId}`;
const call = async (path, options = {}) => {
    const res = await fetch(`${base}${path}`, { ...options, headers: { Authorization: `Bearer ${process.env.GRIST_API_KEY}`, 'Content-Type': 'application/json' } });
    if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
    return res.json();
};
const columns = async (table) => new Map((await call(`/tables/${table}/columns`)).columns.map((c) => [c.id, c.fields]));
const read = async () => {
    const out = await columns(OUTPUTS_TABLE);
    const machine = (await columns(BATCHES_TABLE)).get('Machine');
    const options = JSON.parse(machine.widgetOptions || '{}');
    return {
        columns: NEW_OUTPUT_COLUMNS.filter(([id]) => !out.has(id)),
        wrong: NEW_OUTPUT_COLUMNS.filter(([id, type]) => out.has(id) && (out.get(id).type !== type || out.get(id).isFormula)),
        options, machines: MACHINE_LIST.filter((m) => !(options.choices || []).includes(m))
    };
};

const before = await read();
if (before.wrong.length) throw new Error(`Already there with another type: ${before.wrong.map(([id]) => id).join(', ')}`);
const actions = [
    ...before.columns.map(([id, type, label]) => ['AddColumn', OUTPUTS_TABLE, id, { type, label, isFormula: false, formula: '' }]),
    ...(before.machines.length ? [['ModifyColumn', BATCHES_TABLE, 'Machine', {
        widgetOptions: JSON.stringify({ ...before.options, choices: [...(before.options.choices || []), ...before.machines] })
    }]] : [])
];
console.log('columns to add:', before.columns.map(([id]) => id).join(', ') || 'none');
console.log('press names to add:', before.machines.join(', ') || 'none');
if (!actions.length || flag !== '--apply') process.exit(0);

// One bundle: applied whole or not at all.
await call('/apply', { method: 'POST', body: JSON.stringify(actions) });
const after = await read();
if (after.columns.length || after.wrong.length || after.machines.length) throw new Error(`Not all there: ${JSON.stringify(after)}`);
console.log('done, and read back correctly. choices now:', after.options.choices.length);
