// The printing list a press operator works from, one per batch. It is read in
// the app; no paper is printed (user, 23 Dec 2026).
//
// Built from the office's own sheets (photos from the user, 22 Dec 2026, kept in
// .local/printing-jobs-and-plates/list-formats). Each kind of press has its own
// columns, but every list reads the same way:
//
//   - one row per sub-order, numbered
//   - the design OK screenshot beside the shop, so the operator sees what the
//     customer approved (user, 22 Dec 2026)
//   - the Order ID and the Grist sub-order id (user, 22 Dec 2026)
//   - sorted by printing colour, then stitching, handle, d-cut, then size, so
//     one ink setup covers adjacent rows (user, 22 and 26 Dec 2026)
//   - kgs are the order plus 10% (user, 22 Dec 2026: "10% extra")
//   - plates: SAME is one plate for both sides, DIFFERENT is two (user,
//     22 Dec 2026) -- the order's Plate_Count
//   - no blank columns to write in: what the operator records after printing is
//     entered in the app (printingEntry.js)
//
// The header names the factory dates the list covers. Duty numbers are not
// carried over (user, 22 Dec 2026).

import { choiceText } from '../../grist/gristValues.js';
import { byColour, colourKey, isFullDesign, machineKind, MACHINES, MULTI_COLOUR } from './printingMachines.js';
import { dcutBagCount } from '../production/printingList.js';

const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);
const norm = (v) => String(v ?? '').trim().toUpperCase();

// Always 10% over the order (user, 22 Dec 2026). The MHP Sweets 150 kg order
// went out at 160 on paper; that was a slip, not a rule.
export const EXTRA = 0.10;

const isPieces = (so) => norm(so?.qtyType) === 'PIECES';
const round2 = (x) => Math.round(x * 100) / 100;

// The weight to print: what the customer ordered, plus the extra. Blank on an
// order quoted in pieces -- it names no weight, and one worked out from the
// cloth would be read as a figure off the scale.
export const kgsFor = (so) => {
    if (isPieces(so) || so?.qty === '' || so?.qty == null) return null;
    return round2(num(so.qty) * (1 + EXTRA));
};

// The office's bags per kg, by cut and size, at 80 GSM. Read off its own
// "DEC 16 TO 19" single colour sheets (user, 26 Dec 2026), where every row works
// out to these. Handle 16x20 at 38 looks high beside 16x18 at 36, but both of
// its rows say so.
const PER_KG_80 = {
    DCUT: { '9x11': 91, '10x14': 69, '12x14': 58, '12x16': 52, '12x18': 44, '14x18': 38, '14x20': 36, '16x18': 34, '16x20': 31 },
    HANDLE: { '14x20': 38, '16x18': 36, '16x20': 38 }
};
export const officePerKg = (so) => {
    if (norm(so?.material) !== 'NON-WOVEN' || num(so?.bagGsm) !== 80) return null;
    return PER_KG_80[norm(so.model)]?.[`${num(so.bagW)}x${num(so.bagH)}`] ?? null;
};

// How many bags to print.
//
// A pieces order says so: the order plus the extra, rounded up -- a part of a
// bag cannot be printed. A weight order names no count, so it is worked out from
// the office's bags per kg, on whole kgs as the office does (16.5 kg of 10x14 is
// 16 x 69 = 1,104). A size not in that chart is worked out from the bag's cloth,
// the way the production sheets do it; that runs 5-13% under the office's
// figure, so it is marked approximate.
export const bagsFor = (so, perKg = officePerKg) => {
    if (isPieces(so)) return { count: Math.ceil(num(so.qty) * (1 + EXTRA) - 1e-9), approx: false };
    const kg = kgsFor(so);
    if (kg == null) return null;
    const chart = num(perKg(so));
    if (chart > 0) return { count: Math.floor(kg) * chart, approx: false };
    const cloth = dcutBagCount({ ...so, qtyType: so.qtyType || 'WEIGHT (KG)' }, EXTRA);
    return cloth ? { count: cloth, approx: true } : null;
};

// The bags in a weight of printed bags off the scale, counted as the list counts
// its target, so weighing the target's kgs gives the target's bags.
export const bagsFromKg = (so, kg) => {
    const weight = num(kg);
    if (!(weight > 0)) return null;
    const chart = num(officePerKg(so));
    if (chart > 0) return { count: Math.floor(weight) * chart, approx: false };
    const cloth = dcutBagCount({ ...so, qty: weight, qtyType: 'WEIGHT (KG)' }, 0);
    return cloth ? { count: cloth, approx: true } : null;
};

// The weight of a count of sheets: the sheet's area x its GSM. A square inch is
// 0.00064516 square metres.
export const kgFromSheets = (so, sheets) => {
    const [w, h] = String(so?.sheetSize || '').toLowerCase().split('x').map(num);
    const kg = num(sheets) * w * (h || 0) * 0.00064516 * num(so?.bagGsm) / 1000;
    return kg > 0 ? round2(kg) : null;
};

// The sheets a stitching order is printed on: a front and a back to every bag.
// With two plates (DIFFERENT) each plate prints half of them, and the office
// writes the figure once per plate (Swathi Colours: 1,100 and 1,100).
export const SHEETS_PER_BAG = 2;
export const sheetsFor = (so) => {
    if (norm(so?.model) !== 'STITCHING') return null;
    const bags = bagsFor(so);
    if (!bags || bags.approx) return null;
    const total = bags.count * SHEETS_PER_BAG;
    const plates = plateCount(so);
    return { total, perPlate: plates === 2 ? total / 2 : total };
};

// SAME: one plate prints both sides. DIFFERENT: two plates, one per side.
// Zero or blank is an order nobody counted plates on; it says so rather than
// guessing.
export const plateCount = (so) => (so?.plateCount === '' || so?.plateCount == null ? null : num(so.plateCount));
export const sameOrDifferent = (so) => {
    const n = plateCount(so);
    if (!n) return '';
    return n >= 2 ? 'DIFFERENT' : 'SAME';
};

// Whether the plate comes new from the vendor or old off the rack. A new or
// changed design is a new plate; a repeat with no plate left is made again.
export const plateAge = (so) => {
    const version = norm(so?.designVersion);
    if (version === 'OLD') return norm(so?.oldPlateAvailable) === 'YES' ? 'OLD' : 'NEW';
    return version ? 'NEW' : '';
};

const plateWord = (so) => (norm(so?.plate) === 'STEREO' ? 'STEREO' : 'PLATE');
export const plateText = (so) => {
    const age = plateAge(so);
    return [sameOrDifferent(so), age && `${age} ${plateWord(so)}`].filter(Boolean).join(' ');
};

const MODEL_TEXT = { DCUT: 'D CUT', UCUT: 'U CUT', HANDLE: 'HANDLE', STITCHING: 'STITCHING', MISPRINT: 'MISPRINT' };
const MATERIAL_TEXT = { 'NON-WOVEN': 'NW', 'BOPP LAMINATED': 'BOPP', 'BIO-DEGRADABLE': 'BIO' };
// The plastic grade the cover is made of: LD or HM.
export const coverModel = (so) => {
    const roll = norm(so?.rollMaterial);
    if (roll === 'PL LD') return 'LD';
    if (roll === 'PL HM') return 'HM';
    return roll.replace(/^PL\s+/, '');
};
export const modelText = (so) => {
    const model = MODEL_TEXT[norm(so?.model)] || norm(so?.model);
    const material = norm(so?.material) === 'PLASTIC' ? coverModel(so) : (MATERIAL_TEXT[norm(so?.material)] || norm(so?.material));
    return [model, material].filter(Boolean).join(' ');
};

// The size the press is set for: the sheet for a stitching order, the bag for
// everything else. Written as the order writes it -- 12x14 and 14x12 are not the
// same job.
export const pressSize = (so) => {
    if (norm(so?.model) === 'STITCHING' && so?.sheetSize) return String(so.sheetSize).toLowerCase();
    return so?.bagW && so?.bagH ? `${so.bagW}x${so.bagH}` : '';
};
const sizeParts = (so) => {
    const m = /^\s*(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)/i.exec(pressSize(so));
    return m ? [Number(m[1]), Number(m[2])] : [Infinity, Infinity];
};

export const printingText = (so) => (isFullDesign(so) ? MULTI_COLOUR : colourKey(so));

// Printing colour, then the kind of bag -- stitching, handle, d-cut (user,
// 26 Dec 2026), any other after -- then size as a number, 9x12 before 10x14,
// which text would put after, then shop, so one shop's sizes sit together.
const BAG_TYPES = ['STITCHING', 'HANDLE', 'DCUT'];
const bagTypeRank = (so) => {
    const i = BAG_TYPES.indexOf(norm(so?.model));
    return i < 0 ? BAG_TYPES.length : i;
};
export const rowOrder = (a, b) => {
    const [aw, ah] = sizeParts(a);
    const [bw, bh] = sizeParts(b);
    return byColour(printingText(a), printingText(b))
        || bagTypeRank(a) - bagTypeRank(b)
        || aw - bw || ah - bh
        || String(a.shop ?? '').localeCompare(String(b.shop ?? ''))
        || num(a.id) - num(b.id);
};

// What a press prints of an order, for sharing the day's work between presses:
// bags, since every bag is an impression whatever it weighs. An order whose
// count cannot be worked out counts as its kgs at 40 bags a kg, about the
// middle of the range, so it is not treated as no work at all.
export const printLoad = (so, perKg) => {
    const bags = bagsFor(so, perKg);
    if (bags) return bags.count;
    return num(kgsFor(so)) * 40;
};

const dateOf = (v) => {
    if (v === null || v === undefined || v === '' || typeof v === 'object') return '';
    const d = new Date(Number(v) * 1000);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

// One row of the list, every column any press uses; the columns below pick.
export const sheetRow = (so, i, perKg) => {
    const bags = bagsFor(so, perKg);
    const sheets = sheetsFor(so);
    return {
        no: i + 1,
        subOrderId: so.id,
        orderId: so.orderId ?? '',
        shop: so.shop ?? '',
        city: so.city ?? '',
        model: modelText(so),
        factoryDate: dateOf(so.factoryDate), factoryAt: num(so.factoryDate) || null,
        size: pressSize(so),
        gsm: so.bagGsm ?? '',
        bagColour: choiceText(so.bagColour),
        printing: printingText(so),
        bags: bags ? bags.count : null,
        bagsApprox: Boolean(bags?.approx),
        kgs: kgsFor(so),
        plates: plateCount(so) || '',
        plate: plateText(so),
        sheets: sheets ? sheets.perPlate : null,
        sheetsTotal: sheets ? sheets.total : null,
        coverModel: coverModel(so),
        sidepatty: so.sidepattyWidth ?? '',
        handleColour: choiceText(so.handleColour),
        urgent: Boolean(so.urgent)
    };
};

// The columns of each kind of press, as the office lays them out.
const IDENT = [['no', 'No'], ['design', 'Design OK'], ['shop', 'Shop Name - City'], ['orderId', 'Order ID (Sub-order)']];

const OFFSET = [
    ...IDENT, ['model', 'Model'], ['factoryDate', 'Factory Date'], ['size', 'Bag Size'], ['gsm', 'GSM'],
    ['bagColour', 'Bag Colour'], ['printing', 'Printing'], ['bags', 'No of Bags'], ['plates', 'No of Plates'],
    ['plate', 'Same or Diff'], ['kgs', 'Kgs']
];

const FOUR = [
    ...IDENT, ['model', 'Model'], ['factoryDate', 'Factory Date'], ['gsm', 'GSM'], ['size', 'Sheet / Bag Size'],
    ['printing', 'Printing'], ['sheets', 'No of Sheets'], ['bags', 'No of Bags'], ['plates', 'No of Plates'],
    ['plate', 'Same or Diff'], ['kgs', 'Kgs']
];

const PLASTIC = [
    ...IDENT, ['model', 'Model'], ['factoryDate', 'Factory Date'], ['size', 'Bag Size'], ['gsm', 'GSM'],
    ['bagColour', 'Bag Colour'], ['printing', 'Printing Colour'], ['kgs', 'No of Kgs'], ['plates', 'No of Plates'],
    ['plate', 'Same or Diff']
];

const STEREO = [
    ...IDENT, ['model', 'Type'], ['factoryDate', 'Factory Date'], ['size', 'Bag Size'], ['gsm', 'GSM'],
    ['bagColour', 'Bag Colour'], ['printing', 'Printing Colour'], ['coverModel', 'Cover Model'], ['kgs', 'No of Kgs'],
    ['plates', 'No of Stereos'], ['plate', 'Same or Diff'], ['sidepatty', 'Sidepatty Inches'], ['handleColour', 'Handle Colour']
];

const COLUMNS = {
    [MACHINES.SINGLE]: OFFSET,
    [MACHINES.DOUBLE]: OFFSET,
    [MACHINES.THREE]: OFFSET,
    [MACHINES.FOUR]: FOUR,
    [MACHINES.PLASTIC]: PLASTIC,
    [MACHINES.STEREO]: STEREO,
    [MACHINES.SCREEN]: OFFSET
};

export const sheetColumns = (machine) => (COLUMNS[machineKind(machine)] || OFFSET)
    .map(([key, label]) => ({ key, label }));

// The whole list for a set of orders on one press: its columns, its rows in
// order, the totals and the factory dates it covers.
export const printingSheet = (machine, subOrders, perKg) => {
    const sorted = [...(subOrders || [])].sort(rowOrder);
    const rows = sorted.map((so, i) => sheetRow(so, i, perKg));
    const dates = sorted.map((so) => num(so.factoryDate)).filter(Boolean);
    const sum = (key) => round2(rows.reduce((t, r) => t + num(r[key]), 0));
    return {
        machine,
        columns: sheetColumns(machine),
        rows,
        totals: { bags: sum('bags'), kgs: sum('kgs'), sheets: rows.reduce((t, r) => t + num(r.sheetsTotal), 0) },
        approxBags: rows.some((r) => r.bagsApprox),
        from: dates.length ? dateOf(Math.min(...dates)) : '',
        to: dates.length ? dateOf(Math.max(...dates)) : ''
    };
};

const fmt = (n) => (n == null ? '' : Number(n).toLocaleString('en-IN'));

// What a row is to print, in the unit its press counts: sheets for stitching,
// otherwise bags, and kgs where the order was weighed.
export const targetText = (row) => [
    row.sheets != null ? `${fmt(row.sheetsTotal)} sheets${row.sheets !== row.sheetsTotal ? ` (${fmt(row.sheets)} per plate)` : ''}` : null,
    row.bags != null ? `${row.bagsApprox ? '~' : ''}${fmt(row.bags)} bags` : null,
    row.kgs != null ? `${row.kgs} kg` : null
].filter(Boolean).join(' · ');

