// Who may write what on the printing tables, for people who are not doc owners
// (user, 26 Dec 2026). Nobody but an owner can delete a batch, job or row.
//
//   press operators            read batches, jobs and rows; start and finish an
//                              ink that is not finished; save a printed quantity once, when
//                              the shop's bags are kept
//   PRINTING PLATES INCHARGE   read the same; mark plates collected and
//                              returned, which also writes the job's plates,
//                              registers a new design's plate when it is first
//                              picked, and dates the design's last use
//
//   PRINTING MATERIAL COLLECTOR  read the same; mark a shop's bags kept, once
//   PRINTING CHECKING          read the same; a printed shop's misprint and
//                              wastage, once, and the job's wastage
//   PRINTING LIST MAKER        read the same; make batches with their jobs and rows;
//                              correct a saved row's figures
//   operators and list maker   read the picture, note and medium of FINALISED
//                              DESIGN conversations: the Design OK screenshot
//
// It also adds the Team roles these need (SCREEN PRINT's operator, list maker).
//
//   GRIST_API_KEY=... node scripts/add-printing-access-rules.mjs <docId> [--apply]
//
// Without --apply it only lists what is missing. Safe to run twice.
import { OPERATOR_ROLES, LIST_MAKER, MATERIAL_COLLECTOR, CHECKER, MACHINES, operatorRoleFor } from '../src/domain/printing/printingMachines.js';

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
const newRoles = [operatorRoleFor(MACHINES.SCREEN), LIST_MAKER, MATERIAL_COLLECTOR, CHECKER].filter((r) => !teamOptions.choices.includes(r));
const teamRoles = [...teamOptions.choices, ...newRoles];
const OPERATOR = `(${OPERATOR_ROLES.filter((r) => teamRoles.includes(r)).map(has).join(' or ')})`;
const MAKER = has(LIST_MAKER);
const PLATES = has('PRINTING PLATES INCHARGE');
const COLLECTOR = has(MATERIAL_COLLECTOR);
const CHECKS = has(CHECKER);
// Each person enters a shop once: its bags kept, then its printed quantity, then
// its misprint and wastage (user, 26 Dec 2026). A printed row always has one of
// these above 0 (printingEntry, main fields).
const MAIN = ['Printed_Count', 'Printed_Weight_Kg_', 'Sheets_Printed', 'Billing_Weight_Kg_'].map((c) => `rec.${c}`);
const PRINTED = `(${MAIN.join(' or ')})`;
const CORRECTOR = `(${MAKER} or ${has('FACTORY PRINTING')})`;
const PRINTED_COLS = 'Printed_Count,Printed_Weight_Kg_,Sheets_Printed,Rolls_Used,Return_Rolls,Billing_Weight_Kg_';
const CHECK_COLS = 'Misprint_Weight_Kg_,Wastage_Weight_Kg_,Misprint_Bags,Checking_Done';
const JOB_COLS = 'Printing_Started,Printing_Completed,Damaged_Plates';
// The operator's columns before the checking area had its own.
const REGROUPED = [
    ['Printing_Job_Outputs', 'Printed_Count,Printed_Weight_Kg_,Misprint_Weight_Kg_,Wastage_Weight_Kg_,Sheets_Printed,Misprint_Bags,Rolls_Used,Return_Rolls,Billing_Weight_Kg_', PRINTED_COLS],
    ['Printing_Jobs', 'Printing_Started,Printing_Completed,Wastage_Weight_Kg_,Damaged_Plates', JOB_COLS]
];

const WANTED = [
    ...['Printing_Job_Batches', 'Printing_Jobs', 'Printing_Job_Outputs'].map((t) => [t, '*', `${OPERATOR} or ${PLATES} or ${MAKER} or ${COLLECTOR} or ${CHECKS}`, '+R']),
    ...['Printing_Job_Batches', 'Printing_Jobs', 'Printing_Job_Outputs'].map((t) => [t, '*', MAKER, '+C']),
    ['Printing_Jobs', JOB_COLS, `${OPERATOR} and not rec.Printing_Completed`, '+U'],
    ['Printing_Jobs', 'Wastage_Weight_Kg_', `${CHECKS} or ${CORRECTOR}`, '+U'],
    ['Printing_Job_Outputs', 'Materials_Kept', `(${COLLECTOR} and not rec.Materials_Kept) or ${CORRECTOR}`, '+U'],
    ['Printing_Job_Outputs', PRINTED_COLS, `(${OPERATOR} and rec.Materials_Kept and not ${PRINTED}) or ${CORRECTOR}`, '+U'],
    ['Printing_Job_Outputs', CHECK_COLS, `(${CHECKS} and ${PRINTED} and not rec.Checking_Done) or ${CORRECTOR}`, '+U'],
    ['Printing_Job_Batches', 'Plates_Collected,Plates_Returned', PLATES, '+U'],
    ['Printing_Jobs', 'Plates', PLATES, '+U'],
    // An order whose plate is not there leaves the job for the next list.
    // So does one whose bags did not come, which can be after printing starts,
    // and one the operator could not print for its plate.
    ['Printing_Jobs', 'Sub_Orders', `(${PLATES} or ${COLLECTOR} or ${OPERATOR}) and not rec.Printing_Completed`, '+U'],
    ['Printing_Job_Outputs', 'Pending_Reason', `((${PLATES} or ${COLLECTOR} or ${OPERATOR}) and not ${PRINTED}) or ${CORRECTOR}`, '+U'],
    ['Printing_Plates', '*', PLATES, '+C'],
    ['Printing_Plates', 'Last_Used_On,Orders', PLATES, '+U'],
    ['Customer_Conversations', 'Notes,Screenshots,Medium', `(${OPERATOR} or ${MAKER} or ${COLLECTOR} or ${CHECKS}) and "FINALISED DESIGN" in rec.Outcomes`, '+R']
];

const missing = async () => {
    const resources = await rows('_grist_ACLResources');
    // Seen as regrouped already, so the rules below land on the new groups.
    const regroup = [];
    for (const [t, was, now] of REGROUPED) {
        const res = resources.find((r) => r.tableId === t && r.colIds === was);
        if (res) { res.colIds = now; regroup.push(['UpdateRecord', '_grist_ACLResources', res.id, { colIds: now }]); }
    }
    const rules = await rows('_grist_ACLRules');
    return { resources, rules, regroup, todo: WANTED.filter(([t, cols, f, p]) => {
        const res = resources.find((r) => r.tableId === t && r.colIds === cols);
        return !(res && rules.some((r) => r.resource === res.id && r.aclFormula === f && r.permissionsText === p));
    }) };
};

const { resources, rules, regroup, todo } = await missing();
newRoles.forEach((r) => console.log('new Team role:', r));
regroup.forEach((a) => console.log('regroup columns:', a[3].colIds));
todo.forEach((w) => console.log('missing:', w.join(' | ')));
if (!todo.length && !newRoles.length && !regroup.length) console.log('all rules are there');
if ((!todo.length && !newRoles.length && !regroup.length) || flag !== '--apply') process.exit(0);

const actions = newRoles.length
    ? [['ModifyColumn', 'Team', 'Roles', { widgetOptions: JSON.stringify({ ...teamOptions, choices: teamRoles }) }]] : [];
actions.push(...regroup);
let temp = 0;
for (const [t, cols, aclFormula, permissionsText] of todo) {
    const res = resources.find((r) => r.tableId === t && r.colIds === cols);
    let resource = res?.id;
    // The same rule from an earlier run, naming fewer operator roles: reword it.
    const older = rules.find((r) => r.resource === resource && r.permissionsText === permissionsText
        && r.aclFormula.includes(has(OPERATOR_ROLES.find((o) => teamOptions.choices.includes(o)))));
    // Or the rule on the same columns before operators were added to it.
    const plates = rules.find((r) => r.resource === resource && r.permissionsText === permissionsText && r.aclFormula.includes(PLATES) && !r.aclFormula.includes('PRINTING OPERATOR'));
    if (plates && ['Sub_Orders', 'Pending_Reason'].includes(cols)) { actions.push(['UpdateRecord', '_grist_ACLRules', plates.id, { aclFormula }]); continue; }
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
if (after.todo.length || after.regroup.length) throw new Error(`Not all there: ${JSON.stringify(after.todo)}`);
console.log(`done: ${todo.length} rules added and read back`);
