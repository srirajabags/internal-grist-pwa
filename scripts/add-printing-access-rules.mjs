// Who may write what on the printing tables, for people who are not doc owners
// (user, 26 Dec 2026). Nobody but an owner can delete a batch, job or row.
//
//   press operators            read batches, jobs and rows; start and finish an
//                              ink that is not finished; save the row figures
//   PRINTING PLATES INCHARGE   read the same; mark plates collected and
//                              returned, which also writes the job's plates,
//                              registers a new design's plate when it is first
//                              picked, and dates the design's last use
//
//   PRINTING LIST MAKER        read the same; make batches with their jobs and rows
//   operators and list maker   read the picture, note and medium of FINALISED
//                              DESIGN conversations: the Design OK screenshot
//
// It also adds the Team roles these need (SCREEN PRINT's operator, list maker).
//
//   GRIST_API_KEY=... node scripts/add-printing-access-rules.mjs <docId> [--apply]
//
// Without --apply it only lists what is missing. Safe to run twice.
import { NEW_OUTPUT_COLUMNS } from '../src/domain/printing/printingEntry.js';
import { OPERATOR_ROLES, LIST_MAKER, MACHINES, operatorRoleFor } from '../src/domain/printing/printingMachines.js';

const [docId, flag] = process.argv.slice(2);
if (!docId || !process.env.GRIST_API_KEY) { console.error('usage: GRIST_API_KEY=... node add-printing-access-rules.mjs <docId> [--apply]'); process.exit(1); }
const base = `https://grist.srirajabags.in/api/docs/${docId}`;
const call = async (path, body) => {
    const res = await fetch(`${base}${path}`, {
        method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
        headers: { Authorization: `Bearer ${process.env.GRIST_API_KEY}`, 'Content-Type': 'application/json' }
    });
    if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
    return res.json();
};
const rows = async (table) => (await call(`/tables/${table}/records`)).records.map((r) => ({ id: r.id, ...r.fields }));

const has = (role) => `"${role}" in user.Team.Roles`;
const teamOptions = JSON.parse((await call('/tables/Team/columns')).columns.find((c) => c.id === 'Roles').fields.widgetOptions);
const newRoles = [operatorRoleFor(MACHINES.SCREEN), LIST_MAKER].filter((r) => !teamOptions.choices.includes(r));
const teamRoles = [...teamOptions.choices, ...newRoles];
const OPERATOR = `(${OPERATOR_ROLES.filter((r) => teamRoles.includes(r)).map(has).join(' or ')})`;
const MAKER = has(LIST_MAKER);
const PLATES = has('PRINTING PLATES INCHARGE');
const FIGURES = ['Printed_Count', 'Printed_Weight_Kg_', 'Misprint_Weight_Kg_', ...NEW_OUTPUT_COLUMNS.map(([id]) => id)].join(',');

const WANTED = [
    ...['Printing_Job_Batches', 'Printing_Jobs', 'Printing_Job_Outputs'].map((t) => [t, '*', `${OPERATOR} or ${PLATES} or ${MAKER}`, '+R']),
    ...['Printing_Job_Batches', 'Printing_Jobs', 'Printing_Job_Outputs'].map((t) => [t, '*', MAKER, '+C']),
    ['Printing_Jobs', 'Printing_Started,Printing_Completed,Wastage_Weight_Kg_,Damaged_Plates', `${OPERATOR} and not rec.Printing_Completed`, '+U'],
    ['Printing_Job_Outputs', FIGURES, OPERATOR, '+U'],
    ['Printing_Job_Batches', 'Plates_Collected,Plates_Returned', PLATES, '+U'],
    ['Printing_Jobs', 'Plates', PLATES, '+U'],
    // An order whose plate is not there leaves the job for the next list.
    ['Printing_Jobs', 'Sub_Orders', `${PLATES} and not rec.Printing_Started`, '+U'],
    ['Printing_Plates', '*', PLATES, '+C'],
    ['Printing_Plates', 'Last_Used_On,Orders', PLATES, '+U'],
    ['Customer_Conversations', 'Notes,Screenshots,Medium', `(${OPERATOR} or ${MAKER}) and "FINALISED DESIGN" in rec.Outcomes`, '+R']
];

const missing = async () => {
    const resources = await rows('_grist_ACLResources');
    const rules = await rows('_grist_ACLRules');
    return { resources, rules, todo: WANTED.filter(([t, cols, f, p]) => {
        const res = resources.find((r) => r.tableId === t && r.colIds === cols);
        return !(res && rules.some((r) => r.resource === res.id && r.aclFormula === f && r.permissionsText === p));
    }) };
};

const { resources, rules, todo } = await missing();
newRoles.forEach((r) => console.log('new Team role:', r));
todo.forEach((w) => console.log('missing:', w.join(' | ')));
if (!todo.length && !newRoles.length) console.log('all rules are there');
if ((!todo.length && !newRoles.length) || flag !== '--apply') process.exit(0);

const actions = newRoles.length
    ? [['ModifyColumn', 'Team', 'Roles', { widgetOptions: JSON.stringify({ ...teamOptions, choices: teamRoles }) }]] : [];
let temp = 0;
for (const [t, cols, aclFormula, permissionsText] of todo) {
    const res = resources.find((r) => r.tableId === t && r.colIds === cols);
    let resource = res?.id;
    // The same rule from an earlier run, naming fewer operator roles: reword it.
    const older = rules.find((r) => r.resource === resource && r.permissionsText === permissionsText
        && r.aclFormula.includes(has(OPERATOR_ROLES.find((o) => teamOptions.choices.includes(o)))));
    if (older && aclFormula.includes('PRINTING OPERATOR')) { actions.push(['UpdateRecord', '_grist_ACLRules', older.id, { aclFormula }]); continue; }
    const mine = rules.filter((r) => r.resource === resource).sort((a, b) => a.rulePos - b.rulePos);
    let rulePos;
    if (cols === '*') {
        // Just before the table's last rule, which refuses everyone else.
        const last = mine[mine.length - 1];
        if (!last || last.aclFormula || last.permissionsText !== '-CRUD') throw new Error(`${t}: its last rule is not the refusal expected`);
        rulePos = (mine[mine.length - 2].rulePos + last.rulePos) / 2;
    } else {
        const whole = resources.find((r) => r.tableId === t && r.colIds === '*');
        rulePos = Math.min(...rules.filter((r) => r.resource === whole.id).map((r) => r.rulePos)) - 0.0001;
        // Beside rules already on these columns, it goes before their last one.
        if (mine.length > 1 && !mine[mine.length - 1].aclFormula) rulePos = (mine[mine.length - 2].rulePos + mine[mine.length - 1].rulePos) / 2;
        if (!resource) { resource = --temp; actions.push(['AddRecord', '_grist_ACLResources', resource, { tableId: t, colIds: cols }]); }
    }
    actions.push(['AddRecord', '_grist_ACLRules', null, { resource, aclFormula, permissionsText, rulePos }]);
}
await call('/apply', actions);
const after = await missing();
if (after.todo.length) throw new Error(`Not all there: ${JSON.stringify(after.todo)}`);
console.log(`done: ${todo.length} rules added and read back`);
