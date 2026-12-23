// Pure config + logic for creating a Production Job Batch.
// No React / no network here so the grouping + stock-allocation rules are easy
// to read, tweak and test in isolation. The CreateBatchModal feeds this module
// plain rows fetched from Grist and renders whatever `buildPlan` returns.

// The batch types offered in the Create-Batch flow, mirrored from
// Factory_Production_Job_Batches.Type metadata. ROLLS TO UCUT and ROLLS TO WCUT
// are parked for now — their OUTPUT_TYPE / qualification rules stay defined below
// so they can be re-added here without further changes.
// ROLLS TO MODEL SHEETS is deliberately absent: a model-number order is a sheet
// order like any other, cut on the same machine from the same white virgin roll,
// and it is planned inside ROLLS TO SHEETS. Its constants are kept below so
// batches created before the merge still read correctly.
export const BATCH_TYPES = [
    'ROLLS TO SHEETS',
    'ROLLS TO DCUT',
    'ROLLS TO SIDEPATTY',
    'ROLLS TO BOTTOMPATTY SHEETS',
    'ROLLS TO HANDLES',
    'ROLLS TO PRESSING HANDLES'
];

// Only sub-orders updated to the factory on/after this date are ever considered,
// unless the operator picks a later start date in the wizard.
export const HARD_START_DATE = '2026-08-16';

// Each batch type turns rolls into one finished/semi-finished output form. The
// value is the Inventory_Item_Codes.Type string for that output.
export const OUTPUT_TYPE = {
    'ROLLS TO SHEETS': 'SHEET',
    'ROLLS TO MODEL SHEETS': 'SHEET',
    'ROLLS TO DCUT': 'DCUT BAG',
    'ROLLS TO UCUT': 'UCUT BAG',
    'ROLLS TO WCUT': 'WCUT BAG',
    'ROLLS TO SIDEPATTY': 'SIDEPATTY',
    'ROLLS TO BOTTOMPATTY SHEETS': 'BOTTOMPATTY SHEET',
    'ROLLS TO HANDLES': 'READYMADE HANDLE',
    'ROLLS TO PRESSING HANDLES': 'PRESSING HANDLE'
};

// A model-number order is answered outright by a sheet already printed with that
// model, which is not what the job produces: the job cuts a plain white virgin
// sheet and the number goes on afterwards, at printing. Groups carry the
// distinction on attrs.finishedType -- see groupAttrs.

// The fewest sheets worth setting the press up for, by sheet size.
//
// A model number is printed onto plain white stock, and the plate is made for that
// customer. Cutting two hundred sheets for one order and setting the same plate up
// again next month costs more than the paper does, so a run is lifted to a round
// number and the surplus waits on the shelf for the next order of that model.
//
// Counted in sheets, before the production overage: 1000 becomes 1100 once the
// 10% is added. A size not listed here has no floor -- it is cut to the order.
// Keys are smaller x bigger, the way sizes are compared everywhere else -- a
// 24x17 sheet and a 17x24 one are the same sheet.
export const MODEL_SHEET_MINIMUMS = {
    '17x24': 1000,   // a 12x16 bag: two 12x17 sheets printed side by side
    '16x19': 1000,   // a 16x18 bag
    '16x21': 1000    // a 16x19 stick bag
};

// The floor for a group, in kg, or 0 where there is none. Read from the sheet size
// the group is cutting and the weight of one of those sheets.
// The minimum for each model in a group, keyed by model.
//
// Every model is its own plate. Two models sharing a job -- same white roll, same
// machine setup -- are still two press setups, so each carries its own minimum and
// the group's floor is the sum. Only a model number has one: a plain run is cut to
// its orders, because there is no plate to amortise.
export const modelSheetMinimums = (subOrders) => {
    const out = new Map();
    for (const so of subOrders || []) {
        if (!isModelNumberSheet(so)) continue;
        const dims = parseSheetSize(so.Sheet_Size);
        const model = norm(firstChoice(so.Bag_Colour));
        if (!dims || !model || out.has(model)) continue;
        const [w, h] = dims;
        const sheets = num(MODEL_SHEET_MINIMUMS[`${Math.min(w, h)}x${Math.max(w, h)}`]);
        if (sheets > 0) out.set(model, { sheets, w, h, gsm: num(so.Bag_GSM) });
    }
    return out;
};

// Total sheets the group must run. `only` narrows it to the models that actually
// need a press setup; without it, every model in the group counts.
export const modelSheetMinimum = (subOrders, only) => {
    let sheets = 0;
    for (const [model, m] of modelSheetMinimums(subOrders)) {
        if (!only || only.has(model)) sheets += m.sheets;
    }
    return sheets;
};

// The floor each model carries, in kg, keyed by model. Kept per model rather than
// as one total because the floor is charged against that model's own orders and
// nothing else's -- see the note on floorExtraKg in allocateStock.
export const modelSheetFloorKgByModel = (subOrders, rate, only) => {
    const out = new Map();
    for (const [model, m] of modelSheetMinimums(subOrders)) {
        if (only && !only.has(model)) continue;
        if (!(m.gsm > 0)) continue;
        // The same overage the orders themselves carry, so a floor of 1000 sheets
        // asks the machine for 1100 exactly as a 1000-sheet order would.
        out.set(model, withOverage('ROLLS TO SHEETS', m.sheets * (m.w * m.h * m.gsm) / PIECE_TO_KG_DIVISOR, rate));
    }
    return out;
};

// The minimum runs a set of sub-orders carries: one entry per model with a floor,
// saying what its orders ask for and what the press is worth setting up for.
//
// The floor is planned into the roll at batch creation, but it is the operator at
// the machine who has to cut it -- a tick list saying 440 sheets against a job
// carrying roll for 2,200 reads as a mistake, and the run gets cut to the orders.
// So the same table is read again on the job card, off the job's own sub-orders.
//
// Every figure here carries the production overage, because every other figure the
// operator is given does: a 2,000-sheet floor is 2,200 sheets on the machine, the
// same way a 400-sheet order is 440. The table itself is quoted before overage --
// 2,000 is the number of good sheets the plate is worth setting up for, and the
// extra 200 is the wastage allowance that gets it there.
//
// Only a sheet job has a plate to amortise. The same stitching sub-order also
// asks for a side patty and a handle, and it carries the model number wherever it
// goes -- but those jobs cut the strip the orders need and nothing more, so the
// batch type is asked first, exactly as the planner asks it.
// `printedKgByModel` (model -> kg of sheets already printed with it, on the job):
// a model whose orders those sheets answer in full goes through no press, so it
// has no plate to set up and no run -- the planner gives it no floor either
// (allocateStock's floorFor). Job 157-1459 drew its J12 sheets off the shelf and
// the card still asked for the J12 plate's 1,100-sheet run; 800 plain 24x17
// sheets were cut for nothing.
export const modelSheetRuns = (batchType, subOrders, rate, printedKgByModel = null) => {
    const runs = [];
    if (!SHEET_TYPES.has(batchType)) return runs;
    for (const [model, m] of modelSheetMinimums(subOrders)) {
        const lines = (subOrders || []).filter((so) =>
            isModelNumberSheet(so) && norm(firstChoice(so.Bag_Colour)) === model);
        const ordered = groupOutputCount('ROLLS TO SHEETS', lines, rate);
        const orderSheets = Math.ceil(num(ordered.count) - 1e-9);
        const orderKg = lines.reduce((s, so) => s + effectiveQty('ROLLS TO SHEETS', so, rate), 0);
        if (printedKgByModel && num(printedKgByModel.get(model)) >= orderKg - 1e-6) continue;
        const runSheets = Math.ceil(withOverage('ROLLS TO SHEETS', m.sheets, rate) - 1e-9);
        // The same kilos the planner put on the roll for this model, worked out the
        // same way -- the card and the plan must not name two different runs.
        const runKg = m.gsm > 0
            ? withOverage('ROLLS TO SHEETS', m.sheets * (m.w * m.h * m.gsm) / PIECE_TO_KG_DIVISOR, rate)
            : 0;
        runs.push({
            model,
            sheetSize: `${Math.min(m.w, m.h)}x${Math.max(m.w, m.h)}`,
            minSheets: m.sheets,
            runSheets,
            orderSheets,
            extraSheets: Math.max(runSheets - orderSheets, 0),
            runKg,
            orderKg,
            extraKg: Math.max(runKg - orderKg, 0)
        });
    }
    return runs;
};

export const modelSheetFloorKg = (subOrders, rate, only) => {
    let kg = 0;
    for (const v of modelSheetFloorKgByModel(subOrders, rate, only).values()) kg += v;
    return kg;
};

// Sub-order Roll_Material -> Inventory_Item_Codes.Material. Plastic variants have
// no item codes yet, so they intentionally fall through (soft-match returns null).
export const MATERIAL_MAP = {
    'NW REGULAR': 'NW REGULAR',
    'NW VIRGIN': 'NW VIRGIN',
    'NW BOPP': 'NW BOPP',
    'NW OUTSIDE LAMINATION': 'NW OUTSIDE LAMINATION'
};

import { parseChoiceList, firstChoice } from '../../grist/gristValues';
import { sameVintage } from '../inventory/stockAge';

const norm = (v) => String(v ?? '').trim().toUpperCase();
const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);
const isSet = (v) => v !== null && v !== undefined && String(v).trim() !== '';

// Every helper here speaks Sub_Orders column names, but the pages that call them
// carry the same rows in camelCase. One mapper, kept beside the helpers it feeds,
// so no caller is ever tempted to hand a helper half a sub-order.
export const planShape = (so) => ({
    id: so.id,
    Model: so.model, Material: so.material, Print: so.print,
    Roll_Material: so.rollMaterial, Quantity: so.qty, Quantity_Type: so.qtyType,
    Bag_Colour: so.bagColour, Bag_GSM: so.bagGsm, Bag_Width: so.bagW, Bag_Height: so.bagH,
    Sheet_Size: so.sheetSize,
    Sidepatty_Colour: so.sidepattyColour, Sidepatty_GSM: so.sidepattyGsm,
    Sidepatty_Width: so.sidepattyWidth,
    Handle_Colour: so.handleColour
});

// --- What one finished bag needs -------------------------------------------
// The factory's bill of materials, in one editable place. Each rule pairs a
// `combination` — filters matched against the sub-order — with `requirements`:
// how many of each output item ONE finished bag needs. Everything downstream
// (planned kg, bundles, the output counts shown in the batch modal) reads these
// numbers, so changing a count here changes the plan.
//
// combination values are matched case-insensitively and may be:
//   'STITCHING'            exact value
//   ['DCUT', 'UCUT']       any one of these
//   '*'                    any non-empty value
// Rules are tried top-down and the FIRST match wins, so keep the specific ones
// above the general ones. requirements keys are Inventory_Item_Codes types (the
// output types in OUTPUT_TYPE / outputTypeFor); an item absent from a rule is
// simply not needed by that bag.
export const OUTPUT_REQUIREMENTS = [
    {
        label: 'Stitching bag with a printed side patty (its gusset is a bottom patty)',
        combination: { Model: 'STITCHING', Sidepatty_Colour: 'PRINTED' },
        requirements: {
            'SHEET': 2,                  // front + back
            'MODEL NUMBER SHEET': 2,
            'READYMADE HANDLE': 2,       // one pair
            'BOTTOMPATTY': 1
        }
    },
    {
        label: 'Stitching bag with a plain side patty',
        combination: { Model: 'STITCHING' },
        requirements: {
            'SHEET': 2,                  // front + back
            'MODEL NUMBER SHEET': 2,
            'READYMADE HANDLE': 2,
            'SIDEPATTY': 1
        }
    },
    {
        label: 'Handle-model bag (d-cut body, pressing handles)',
        combination: { Model: 'HANDLE' },
        requirements: {
            'HANDLE BAG': 1,
            'DCUT BAG': 1,
            'PRESSING HANDLE': 2,
            'SIDEPATTY': 1,
            'BOTTOMPATTY': 1
        }
    },
    {
        label: 'Cut bag (d-cut / u-cut / w-cut)',
        combination: { Model: ['DCUT', 'UCUT', 'WCUT'] },
        requirements: {
            'DCUT BAG': 1, 'UCUT BAG': 1, 'WCUT BAG': 1,
            'SIDEPATTY': 1, 'BOTTOMPATTY': 1
        }
    },
    {
        label: 'Plain (unstitched) sheet order',
        combination: { Model: 'PLAIN' },
        requirements: { 'SHEET': 1, 'MODEL NUMBER SHEET': 1 }
    }
];

// --- Extra production per batch type ---------------------------------------
// Some processes have to start more than the orders need: misprints and cutting
// wastage mean a run of 3,000 sheets is put on as 3,300. The fraction here is
// added to the requirement of every group of that batch type, so it carries
// through the roll allocation, the planned output and the counts on screen.
// 0 (or a type left out) = make exactly what the orders need.
export const PRODUCTION_OVERAGE = {
    'ROLLS TO SHEETS': 0.10,          // misprints + cutting wastage
    'ROLLS TO MODEL SHEETS': 0.10,   // printed the same way, same allowance
    'ROLLS TO DCUT': 0.10,
    'ROLLS TO UCUT': 0.10,
    'ROLLS TO WCUT': 0,
    'ROLLS TO SIDEPATTY': 0.10,
    'ROLLS TO BOTTOMPATTY SHEETS': 0.10,
    'ROLLS TO HANDLES': 0.10,
    'ROLLS TO PRESSING HANDLES': 0.10
};

export const overageRate = (batchType) => num(PRODUCTION_OVERAGE[batchType]) || 0;

// Note this lifts the whole requirement, including any part met from finished
// godown stock — ready stock carries no misprint risk, so if that matters the
// allowance should be split out to the roll-produced share only.
// `rate` lets a job apply the overage it was actually planned with, stored on the
// job when the batch was created. Without it a change to PRODUCTION_OVERAGE would
// silently re-price every job ever run.
export const withOverage = (batchType, qty, rate) =>
    qty * (1 + (rate == null ? overageRate(batchType) : num(rate)));

// Pieces per bundle, by output item type — how the godown counts that form
// (mirrors InventoryView). Sheets and bags are counted one at a time.
export const PIECES_PER_BUNDLE = {
    'SIDEPATTY': 50, 'BOTTOMPATTY': 50,
    // A stitched handle is stocked in bundles of 100. A pressing handle is not
    // stocked at all -- it is counted in pieces, two to a bag.
    'READYMADE HANDLE': 100
};

const matchesCombination = (combination, so) =>
    Object.entries(combination).every(([field, want]) => {
        const have = norm(so[field]);
        if (want === '*') return have !== '';
        if (Array.isArray(want)) return want.some((w) => norm(w) === have);
        return norm(want) === have;
    });

// The rule that governs a sub-order, or null when none matches.
export const requirementRule = (so) => OUTPUT_REQUIREMENTS.find((r) => matchesCombination(r.combination, so)) || null;

// How many `outputType` items one bag of this sub-order needs. null when the
// sub-order matches no rule, or its rule does not use that item at all.
export const perBagRequirement = (so, outputType) => {
    const rule = requirementRule(so);
    if (!rule) return null;
    const key = Object.keys(rule.requirements).find((k) => norm(k) === norm(outputType));
    return key === undefined ? null : num(rule.requirements[key]);
};

// Types counted in bundles/pieces rather than kg (mirrors the Grist
// Planned_Count_Bundles_ formula). Side/bottom patty are cut from raw rolls and
// allocated in kg (see below), so only the handle types are piece-counted.
const HANDLE_TYPES = new Set(['ROLLS TO HANDLES', 'ROLLS TO PRESSING HANDLES']);

// A handle is a strip cut from a roll, 2 inches wide at 90 GSM: 13 inches long for
// a stitched handle, 14.5 for a pressing handle. Planning works in the kg of roll
// that takes, like every other type -- what varies is only how the output is
// counted afterwards.
const HANDLE_DIMS = {
    'ROLLS TO HANDLES': { width: 2, height: 13, gsm: 90 },
    'ROLLS TO PRESSING HANDLES': { width: 2, height: 13, gsm: 90 }
};

// A handle can be cut from either weight of 2" roll, and the godown is clearing
// its 90 GSM stock before moving to 110 -- so 90 is tried first and 110 is the
// fallback, per colour, as each colour runs out.
//
// A job takes one weight or the other, never a mix. The handles a job produces are
// booked against an item code whose GSM has to match the fabric they were cut
// from, and a job holding rolls of both weights has no single honest answer.
const HANDLE_GSM_PREFERENCE = ['90', '110'];

// Colour values that are not colours: a note to whoever fills the order in later.
// "MATCHING COLOUR" means the handle is to match the bag, and the designer is
// meant to resolve it to a real colour before the order reaches the factory.
//
// Left in place it reaches the allocator as a colour, matches no roll and no item
// code, and the order is reported as having no stock -- which sends somebody to
// the godown to look for fabric that was never the problem. It is an unfinished
// order, and it is worth saying so.
export const PLACEHOLDER_COLOURS = new Set(['MATCHING COLOUR']);

// The placeholder standing where this order's colour should be, or null. Read off
// the group's own colour, so it holds for whichever field a batch type takes its
// colour from -- the handle's, the side patty's or the bag's.
export const unresolvedColour = (batchType, so) => {
    const c = norm(groupAttrs(batchType, so)?.colour);
    return PLACEHOLDER_COLOURS.has(c) ? c : null;
};

// A sheet size the office has not checked yet.
//
// Sheet_Size is computed from the bag by a trigger formula and written with a "#"
// in front of it -- "#16x18". Somebody reads it against the order and takes the
// hash off, or replaces the value outright. Until then the number is a machine's
// guess, and everything downstream of it is too: which roll width the job cuts,
// how many kilos it needs, which item code its output is booked against.
//
// The prefix survives every reader, because parseSheetSize looks for digits and
// ignores what surrounds them. That is deliberate -- an unchecked size still
// displays and still sorts -- but it must never be planned on, so batch creation
// sets these aside before grouping and says why.
export const UNVERIFIED_PREFIX = '#';

export const isUnverifiedSize = (v) => String(v ?? '').trim().startsWith(UNVERIFIED_PREFIX);

// True where a sub-order's own sheet size is still unchecked. Only sheet types
// carry one; for anything else the column is not the size that matters.
export const unverifiedSheetSize = (batchType, so) =>
    (SHEET_TYPES.has(batchType) || batchType === 'ROLLS TO BOTTOMPATTY SHEETS')
    && isUnverifiedSize(so?.Sheet_Size);

// --- Roll-width matching ---
// Some batch types are produced by cutting a roll of a fixed width. A sub-order's
// required roll width is derived from its output geometry (sheet size / bag
// height) and matched to one of these fixed widths — exactly, or the next larger.
const ROLL_WIDTHS_SHEETS = [13, 15, 16, 17, 19];
const ROLL_WIDTHS_DCUT = [27, 32, 36, 42, 45];   // DCUT-model bags
const ROLL_WIDTHS_DCUT_HANDLE = [36, 38, 42];    // HANDLE-model bags (in a DCUT batch)
const ROLL_WIDTHS_SIDEPATTY = [8, 10, 12];       // side-patty strips
const ROLL_WIDTHS_BOTTOMPATTY = [13, 17, 18];    // bottom-patty strips (PRINTED)

// Largest roll width in `widths` that is an exact whole-number multiple of the
// patty strip width (so the roll cuts into strips with no width waste); null when
// none qualifies.
const exactMultipleRollWidth = (stripWidth, widths) => {
    if (!(stripWidth > 0)) return null;
    const multiples = widths.filter((w) => {
        const n = w / stripWidth;
        return n >= 1 && Math.abs(n - Math.round(n)) < 1e-6;
    });
    return multiples.length ? Math.max(...multiples) : null;
};

// Side/bottom patty geometry for a sub-order, or null when required info is
// missing (so the caller can flag it). A PRINTED side patty is really a bottom
// patty: 0.5″ narrower, length = bag width, 110 GSM, cut from the bottom-patty
// roll set. A plain side patty uses its given width, a length that wraps the bag
// (width + 2×(height+1)), its own GSM, and the side-patty roll set.
// A handle colour of STICK means the bag is finished with a stick in place of a
// stitched handle: no handle to make, and the mouth of the bag is shorter.
const usesStick = (so) => norm(so.Handle_Colour) === 'STICK';

export const pattyDims = (so) => {
    const sw = num(so.Sidepatty_Width);
    if (!sw) return null;                                   // no strip width -> flag
    const bw = num(so.Bag_Width);
    if (norm(so.Sidepatty_Colour) === 'PRINTED') {
        if (!bw) return null;                              // need bag width for length
        // Bottom patties and the sheets they are cut from are 90 GSM NW REGULAR
        // throughout the catalogue -- nothing is stocked at 110.
        return { kind: 'BOTTOMPATTY', width: sw - 0.5, length: bw, gsm: '90', rolls: ROLL_WIDTHS_BOTTOMPATTY };
    }
    const bh = num(so.Bag_Height), gsm = num(so.Sidepatty_GSM);
    if (!bw || !bh || !gsm) return null;                  // need bag dims + GSM
    // The gusset runs up one side, across the bottom and down the other. A stitched
    // handle needs an inch over the bag's height at each side; a stick bag has no
    // folded mouth, so it stops two inches short instead.
    const side = usesStick(so) ? bh - 2 : bh + 1;
    return { kind: 'SIDEPATTY', width: sw, length: bw + side * 2, gsm: String(gsm), rolls: ROLL_WIDTHS_SIDEPATTY };
};

// A printed side patty is really a bottom patty, and those are cut from a sheet
// rather than strip by strip. The sheet is as wide as the roll it comes off and as
// long as the bag is wide, and it divides into whole strips across its width --
// 18" / 4.5" = 4 strips, 13" / 6.5" = 2, 17" / 8.5" = 2, matching the floor's
// cutting table. Returns null when the sub-order cannot be sized, or when no roll
// width is an exact multiple of the strip.
export const bottomSheetDims = (so) => {
    const d = pattyDims(so);
    if (!d || d.kind !== 'BOTTOMPATTY') return null;
    const rollWidth = exactMultipleRollWidth(d.width, d.rolls);
    if (!rollWidth) return null;
    const piecesPerSheet = Math.round(rollWidth / d.width);
    if (!(piecesPerSheet >= 1)) return null;
    // Sheet stock is catalogued smaller x bigger, like every other item size.
    const [sheetW, sheetH] = [Math.min(rollWidth, d.length), Math.max(rollWidth, d.length)];
    return {
        stripWidth: d.width,        // the finished bottom patty's width
        stripLength: d.length,      // ... which is the bag's width
        rollWidth,
        piecesPerSheet,
        sheetW,
        sheetH,
        gsm: d.gsm
    };
};

// Sheets a sub-order needs: one bottom patty per bag, divided by what a sheet
// yields. Null when the geometry does not resolve.
export const bottomSheetCount = (so) => {
    const dims = bottomSheetDims(so);
    const bags = bagPieces(so);
    if (!dims || bags == null) return null;
    const perBag = perBagRequirement(so, 'BOTTOMPATTY') ?? 1;
    return (bags * perBag) / dims.piecesPerSheet;
};

// The roll width a patty sub-order needs (exact multiple of its strip width), or
// null when its info is missing or no roll width in the set is an exact multiple.
export const pattyRollWidth = (so) => {
    const d = pattyDims(so);
    return d ? exactMultipleRollWidth(d.width, d.rolls) : null;
};

// What share of a roll's width turns into patty when it is cut into strips: the
// rest is the edge left over. 1 for a standard width, which divides exactly.
export const pattyRollYield = (stripWidth, rollWidth) => {
    const s = num(stripWidth), w = num(rollWidth);
    if (!(s > 0) || !(w >= s)) return 0;
    return (Math.floor(w / s + 1e-9) * s) / w;
};

// A patty strip no standard roll width divides into -- a 7.5" printed side patty
// is a 7" bottom patty, and 13/17/18 all leave an edge -- is cut from a roll that
// is actually on the shelf instead. Order #116510 (Dec 2026) sat in "no matching
// roll width" while a 16" pink roll of exactly that stock (SRB-24) was there.
//
// Only rolls of the patty's own material, colour and GSM count, at least one
// strip wide. The least edge waste wins; then the width with the most fabric
// behind it, so the job can be filled from one width; then the wider roll. Null
// when the shelf has no such roll: the line is still flagged.
export const pattyShelfRollWidth = (so, inventory = []) => {
    const d = pattyDims(so);
    if (!d) return null;
    const a = groupAttrs('ROLLS TO SIDEPATTY', so);
    const wantMat = MATERIAL_MAP[norm(a.material)] || null;
    const kgByWidth = new Map();
    for (const r of inventory) {
        if (norm(r.type) !== 'ROLL') continue;
        if (wantMat && norm(r.material) !== norm(wantMat)) continue;
        if (norm(r.colour) !== norm(a.colour) || norm(r.gsm) !== norm(a.gsm)) continue;
        const w = num(r.width), kg = num(r.availWeight);
        if (!(kg > 0) || !(pattyRollYield(d.width, w) > 0)) continue;
        kgByWidth.set(w, (kgByWidth.get(w) || 0) + kg);
    }
    const ranked = [...kgByWidth.entries()].sort(([wa, ka], [wb, kb]) =>
        (pattyRollYield(d.width, wb) - pattyRollYield(d.width, wa))
        || (kb - ka)
        || (wb - wa));
    return ranked.length ? ranked[0][0] : null;
};

// Batch types whose sub-orders are grouped — and matched to rolls — by roll width
// rather than by output size. One job then represents one physical roll width.
export const ROLL_WIDTH_TYPES = new Set(['ROLLS TO SHEETS', 'ROLLS TO MODEL SHEETS', 'ROLLS TO DCUT']);

// Both sheet batches cut the same way (sheet geometry -> ROLL_WIDTHS_SHEETS) and
// differ only in what the finished sheet is stocked as; see isModelNumberSheet.
export const SHEET_TYPES = new Set(['ROLLS TO SHEETS', 'ROLLS TO MODEL SHEETS']);

// A roll's recorded weight includes the core it is wound on -- cardboard that
// holds the fabric and never becomes a bag. Nobody weighs the core separately, so
// every roll reads a little heavier than the fabric it can actually give. Asking
// for exactly the requirement therefore plans a shortage into every job.
//
// Five per cent is the allowance, applied to the roll side only: ready stock is
// already the finished article and has no core to discount.
export const ROLL_CORE_ALLOWANCE = 0.05;

// The roll weight a job should have on the floor to be able to make `kg` of
// output. Not a bigger requirement -- the job still owes what it owed -- just
// enough fabric behind it that the requirement is reachable.
export const withCoreAllowance = (kg) => num(kg) * (1 + ROLL_CORE_ALLOWANCE);

// How wide a machine is, in inches of roll it can carry side by side in one pass.
//
// Every machine here is one somebody has measured. The rest are left out
// deliberately rather than defaulted -- a DCUT machine may well hold two 27" rolls,
// and model sheets may well run on the plain sheet machine, but nobody has said
// so. Guessing would have the review quietly halve a job's reported machine time,
// and would hand it rolls it has no use for. Adding a line here is how a machine
// joins in; without a fast-moving size for that type it still changes nothing.
const MACHINE_WIDTH_INCHES = {
    'ROLLS TO SHEETS': 64,
    // Side and bottom patty are cut on 64" machines too: five 12" rolls for a 6"
    // side patty, three 18" rolls for a 4.5" bottom patty. Both are ROLLS TO
    // SIDEPATTY jobs; which article comes out depends on whether the patty is
    // printed.
    'ROLLS TO SIDEPATTY': 64
};

// How many rolls of a width fill one pass: three 19" rolls take 57 of the 64
// inches, four 16" rolls take all 64. A job given one more than that is a full
// pass plus a roll running alone, which is the expensive way to cut sheets.
//
// One, for a machine that carries one roll at a time -- which is the answer for
// every type but sheets, and the answer that leaves their behaviour unchanged.
export const rollsPerRun = (batchType, rollWidth) => {
    const capacity = MACHINE_WIDTH_INCHES[norm(batchType)];
    const w = num(rollWidth);
    if (!capacity || !(w > 0)) return 1;
    return Math.max(Math.floor(capacity / w), 1);
};

// Fast-moving articles: the ones the floor runs often enough that the size is
// worth calling out, and -- where the machine can carry more than one roll --
// worth filling the machine for. Anything else is cut to the order and no further.
//
// Read per material, because the same size is not the same decision in every
// fabric: 16x19 is a staple in the plain fabrics but not in BOPP, and 16x21 the
// other way round. Sizes are compared smaller x bigger, like everything else in
// the catalogue, so "21x19" and "19x21" are one size.
//
// NW VIRGIN and NW REGULAR travel together on the sheet sizes -- the same sizes on
// the same machine, differing only in the fabric.
const PLAIN_MATERIALS = ['NW VIRGIN', 'NW REGULAR'];

// Keyed on the article produced rather than on the order, because that is what a
// size means: a 6x54 side patty is the same strip whatever bag it wraps, and a
// patty carries no sheet-size string to read it off.
const FAST_MOVING = [
    { type: 'SHEET', w: 21, h: 19, materials: [...PLAIN_MATERIALS, 'NW BOPP'] },
    { type: 'SHEET', w: 16, h: 19, materials: PLAIN_MATERIALS },
    { type: 'SHEET', w: 16, h: 21, materials: ['NW BOPP'] },
    // Patty, cut on their own machines: a 6" strip comes off a 12" roll two across,
    // a 4.5" bottom patty off an 18" roll four across. Marked so the floor and the
    // planner can see them; no roll is added for them, because nobody has said how
    // much those machines carry.
    { type: 'SIDEPATTY', w: 6, h: 54, materials: ['NW REGULAR'] },
    { type: 'BOTTOMPATTY', w: 4.5, h: 16, materials: ['NW REGULAR'] }
];

// The primitive form: an article's own type, size and fabric. Used where the size
// groups already carry those and there is no sub-order to hand.
export const isFastMovingArticle = (material, outputType, dims) => {
    const w = num(dims?.w), h = num(dims?.h);
    if (!(w > 0) || !(h > 0)) return false;
    const [a, b] = [Math.min(w, h), Math.max(w, h)];
    return FAST_MOVING.some((f) => norm(f.type) === norm(outputType)
        && Math.min(f.w, f.h) === a && Math.max(f.w, f.h) === b
        && f.materials.some((m) => norm(m) === norm(material)));
};

// The same question asked of a sub-order, which knows what it will become.
//
// The material is taken from the group the sub-order lands in, never from the
// order's own Roll_Material. Those are not the same thing: side and bottom patty
// are always cut from NW REGULAR whatever the order says, and orders routinely say
// NW VIRGIN. Reading the order made the review mark nothing while still allocating
// the fill roll -- the allocator asked the group and the pill asked the order, and
// they disagreed on every patty job.
export const isFastMovingSize = (batchType, so) =>
    isFastMovingArticle(groupAttrs(batchType, so).material,
        outputTypeFor(batchType, so), outputDims(batchType, so));

// Smallest available width >= target (exact match wins, else next larger); null
// when nothing is wide enough.
const nextRollWidth = (target, widths) => {
    const sorted = [...widths].sort((a, b) => a - b);
    return sorted.find((w) => w >= target - 1e-6) ?? null;
};

// Parse a "WxH" sheet-size string into [w, h], or null if unparseable (blank or
// junk like "cancel").
const parseSheetSize = (v) => {
    const m = String(v ?? '').toLowerCase().match(/(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)/);
    return m ? [Number(m[1]), Number(m[2])] : null;
};

// The size a printed model sheet is stocked at, which is not always the size the
// machine cut.
//
// A sheet small enough to fit twice inside the press is cut double: a 12x16 bag is
// run as one 24x17 white sheet, printed with the model twice, and cut apart. The
// halves are what reach the godown, so a 12x16 order is answered by 12x17 model
// sheets even though the job produced 24x17 ones. Where nothing was doubled -- a
// 16x18 bag's 16x19 sheet -- the two sizes are the same.
//
// Doubling is detected against the bag, not guessed from the sheet: a sheet is
// twice as wide as its bag only when it holds two of them. Sizes near but not
// double the bag width are left alone -- a BOPP 16" bag is cut 17x18, which is
// wider than the bag and still one sheet.
export const finishedSheetDims = (so) => {
    const dims = parseSheetSize(so?.Sheet_Size);
    if (!dims) return null;
    let [w, h] = dims;
    const bagW = num(so?.Bag_Width), bagH = num(so?.Bag_Height);
    const isDouble = (sheet, bag) => bag > 0 && Math.abs(sheet - 2 * bag) < 0.51;
    if (isDouble(w, bagW)) w /= 2;          // two bags across the sheet
    else if (bagH > 0 && h >= 2 * bagH) h /= 2;   // two bags along it
    return { w, h };
};

// Required roll width for a sub-order, or one of two sentinels:
//   'ignore' -> not enough / junk geometry; drop the sub-order silently.
//   null     -> a genuine requirement that no available roll width can satisfy;
//               the caller flags it during allocation so it is not lost.
//
// A sheet with no standard roll width can carry `_rollWidth`, an off-list width
// chosen for it by offListRollWidths. It is honoured so that grouping and the
// job's attributes see the same width the plan picked.
export const requiredRollWidth = (batchType, so) => {
    if (SHEET_TYPES.has(batchType)) {
        if (typeof so._rollWidth === 'number') return so._rollWidth;
        const dims = parseSheetSize(so.Sheet_Size);
        if (!dims) return 'ignore';
        const [w, h] = dims;
        const rolls = ROLL_WIDTHS_SHEETS;
        // 1st: 16" if it matches either dimension. 2nd: the smaller dimension.
        // 3rd: the larger dimension. Each only if it is an available roll width.
        if (rolls.includes(16) && (w === 16 || h === 16)) return 16;
        const small = Math.min(w, h), large = Math.max(w, h);
        if (rolls.includes(small)) return small;
        if (rolls.includes(large)) return large;
        return null;
    }
    if (batchType === 'ROLLS TO DCUT') {
        const h = num(so.Bag_Height);
        if (!h) return 'ignore';
        // HANDLE-model bags use a tighter allowance (+2") than DCUT bags (+4").
        const handle = norm(so.Model) === 'HANDLE';
        const target = handle ? h * 2 + 2 : h * 2 + 4;
        const rolls = handle ? ROLL_WIDTHS_DCUT_HANDLE : ROLL_WIDTHS_DCUT;
        return nextRollWidth(target, rolls);
    }
    return null;
};

// Roll widths for sheets that no standard width can cut, chosen together.
//
// The standard widths come first, always. A sheet that has none of them on
// either side is cut from a roll as wide as one of its own sides: a 14x21 sheet
// from a 14" roll or a 21" one. Which side is chosen across all such sheets at
// once, and in this order:
//
//   1. as much of the requirement as the shelf can actually fulfil. Merging
//      14x21 and 14x20 into one 14" job is no saving when the only 14" roll
//      covers just one of them and a 20" roll is sitting there for the other --
//      the group is broken rather than left half-planned.
//   2. as few jobs as possible: 14x21 and 21x22 share a 21" job rather than
//      taking one each.
//   3. the narrower rolls.
//
// Fulfilment is judged by allocateStock itself on a scratch copy of the stock,
// so it counts what the plan will count: whole sub-orders, ready sheets, the
// core allowance. Jobs are split by material, colour and GSM regardless, so the
// choice is made separately within each. Returns copies of the sub-orders with
// `_rollWidth` set; a sheet size that cannot be read is left out.
export const offListRollWidths = (batchType, subOrders, inventory = []) => {
    const buckets = new Map();
    for (const so of subOrders) {
        const dims = parseSheetSize(so.Sheet_Size);
        if (!dims) continue;
        const a = groupAttrs(batchType, so);
        const key = [norm(a.material), norm(a.colour), norm(a.gsm)].join(' | ');
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push({ so, sides: [...new Set(dims)].sort((x, y) => x - y) });
    }
    const out = [];
    for (const lines of buckets.values()) {
        const widths = bestOffListWidths(batchType, lines, inventory);
        lines.forEach(({ so }, i) => out.push({ ...so, _rollWidth: widths[i] }));
    }
    return out;
};

// Past this many sheets that could go either way, every combination is no longer
// tried; the best cover is improved one sheet at a time instead.
const OFF_LIST_EXHAUSTIVE = 10;

const bestOffListWidths = (batchType, lines, inventory) => {
    const sideLists = lines.map((l) => l.sides);
    // Rolls of any other width cannot be the answer, and need not be copied for
    // every combination tried.
    const candidates = new Set(sideLists.flat().map(String));
    const stock = inventory.filter((r) => norm(r.type) !== 'ROLL' || candidates.has(norm(r.width)));
    const score = (widths) => scoreOffList(batchType, lines, widths, stock);

    // Fewest jobs, with no regard to stock: the starting point, and the answer
    // when the shelf has nothing for any of them.
    const cover = fewestWidths(sideLists);
    const start = sideLists.map((sides) => sides.find((s) => cover.has(s)));

    const free = sideLists.map((sides, i) => (sides.length > 1 ? i : -1)).filter((i) => i >= 0);
    if (free.length <= OFF_LIST_EXHAUSTIVE) {
        let best = null;
        for (let mask = 0; mask < 2 ** free.length; mask++) {
            const widths = sideLists.map((sides) => sides[0]);
            free.forEach((i, bit) => { if (mask & (1 << bit)) widths[i] = sideLists[i][1]; });
            const sc = score(widths);
            if (!best || better(sc, best.sc)) best = { widths, sc };
        }
        return best.widths;
    }
    // Hill-climb: move one sheet to its other side while that improves things.
    let widths = start;
    let sc = score(widths);
    for (let improved = true, rounds = 0; improved && rounds < 50; rounds++) {
        improved = false;
        for (const i of free) {
            const trial = [...widths];
            trial[i] = sideLists[i].find((s) => s !== widths[i]);
            const tsc = score(trial);
            if (better(tsc, sc)) { widths = trial; sc = tsc; improved = true; }
        }
    }
    return widths;
};

// What a choice of widths would get from the shelf, planned as buildPlan plans
// it: largest group first, each drawing on what the one before left.
const scoreOffList = (batchType, lines, widths, inventory) => {
    const groups = new Map();
    lines.forEach(({ so }, i) => {
        if (!groups.has(widths[i])) groups.set(widths[i], []);
        groups.get(widths[i]).push({ ...so, _rollWidth: widths[i] });
    });
    const stock = inventory.map((r) => ({ ...r }));
    const stockById = new Map(stock.map((r) => [r.itemId, r]));
    let fulfilled = 0;
    const ordered = [...groups.values()]
        .map((sos) => ({ sos, req: sos.reduce((t, so) => t + effectiveQty(batchType, so), 0) }))
        .sort((a, b) => b.req - a.req);
    for (const { sos } of ordered) {
        // As buildPlan does: a model-number sheet decides how the group looks for stock.
        const attrs = groupAttrs(batchType, sos.find(isModelNumberSheet) || sos[0]);
        const alloc = allocateStock(attrs, sos, stock, batchType);
        consumePicks(stockById, alloc.picks);
        fulfilled += alloc.fulfilledQty;
    }
    return {
        fulfilled,
        jobs: groups.size,
        widths: [...groups.keys()].sort((a, b) => a - b),
        narrowSides: widths.filter((w, i) => w === lines[i].sides[0]).length
    };
};

const better = (a, b) => {
    if (Math.abs(a.fulfilled - b.fulfilled) > 1e-6) return a.fulfilled > b.fulfilled;
    if (a.jobs !== b.jobs) return a.jobs < b.jobs;
    for (let i = 0; i < a.widths.length; i++) {
        if (a.widths[i] !== b.widths[i]) return a.widths[i] < b.widths[i];
    }
    return a.narrowSides > b.narrowSides;
};

// Take what a group's picks consume off the working copy of the shelf. A roll
// leaves the shelf whole, so it is committed to its job entirely -- deducting
// only the slice it will use let the very same roll be handed to a second job in
// the same run.
const consumePicks = (stockById, picks) => {
    for (const p of picks) {
        const row = stockById.get(p.itemId);
        if (!row) continue;
        row.availWeight = p.whole != null ? 0 : num(row.availWeight) - p.take;
    }
};

// The smallest set of widths that includes a side of every sheet, narrowest set
// first among ties. Exact by enumeration: a batch's off-list sheets come in a
// handful of sizes. Past that, fall back to taking the width that covers the
// most sheets still uncovered.
const fewestWidths = (sideLists) => {
    const widths = [...new Set(sideLists.flat())].sort((a, b) => a - b);
    const covers = (set) => sideLists.every((sides) => sides.some((s) => set.has(s)));
    if (widths.length <= 16) {
        // Combinations of size k, in ascending order, so the first cover found is
        // both the smallest and the narrowest.
        const pick = (start, k, acc) => {
            if (acc.length === k) return covers(new Set(acc)) ? new Set(acc) : null;
            for (let i = start; i <= widths.length - (k - acc.length); i++) {
                const hit = pick(i + 1, k, [...acc, widths[i]]);
                if (hit) return hit;
            }
            return null;
        };
        for (let k = 1; k <= widths.length; k++) {
            const hit = pick(0, k, []);
            if (hit) return hit;
        }
    }
    const chosen = new Set();
    let left = sideLists;
    while (left.length) {
        const best = widths
            .map((w) => ({ w, n: left.filter((sides) => sides.includes(w)).length }))
            .sort((a, b) => b.n - a.n || a.w - b.w)[0];
        chosen.add(best.w);
        left = left.filter((sides) => !sides.includes(best.w));
    }
    return chosen;
};

// The size of the thing a job actually turns out, for the review and the job
// sheet. A patty is a strip: its width is what the order asked for (less half an
// inch when it is printed, which makes it a bottom patty) and its length wraps the
// bag, so "6 inch" alone does not say what to cut.
export const outputSizeLabel = (batchType, so) => {
    if (SHEET_TYPES.has(batchType)) {
        return { label: 'Sheet', value: so.Sheet_Size || '—' };
    }
    if (batchType === 'ROLLS TO BOTTOMPATTY SHEETS') {
        const d = bottomSheetDims(so);
        return {
            label: 'Bottom sheet',
            value: d ? `${d.sheetW}″ × ${d.sheetH}″ · ${d.piecesPerSheet}/sheet` : '—'
        };
    }
    if (batchType === 'ROLLS TO SIDEPATTY') {
        const d = pattyDims(so);
        if (!d) return { label: 'Side patty', value: '—' };
        return {
            label: d.kind === 'BOTTOMPATTY' ? 'Bottom patty' : 'Side patty',
            value: `${d.width}″ × ${d.length}″`
        };
    }
    // A handle is a fixed strip, the same for every bag on the job -- its size is
    // the strip, never the bag it will end up on.
    if (HANDLE_TYPES.has(batchType)) {
        const d = HANDLE_DIMS[batchType];
        return {
            label: batchType === 'ROLLS TO PRESSING HANDLES' ? 'Pressing handle' : 'Handle',
            value: `${d.width}″ × ${d.height}″`
        };
    }
    const w = so.Bag_Width, h = so.Bag_Height;
    return {
        label: 'Bag',
        value: w && h ? `${w}″ × ${h}″` : w ? `${w}″ wide` : h ? `${h}″ high` : '—'
    };
};

// The colour the OUTPUT is, which is not always the bag's: a handle is the handle
// colour, a printed side patty takes the handle colour it is printed to match.
// This is what an output visual has to be tinted with.
export const outputColour = (batchType, so) => {
    if (HANDLE_TYPES.has(batchType)) {
        return firstChoice(so.Handle_Colour) || firstChoice(so.Sidepatty_Colour) || '';
    }
    if (batchType === 'ROLLS TO SIDEPATTY') {
        return norm(so.Sidepatty_Colour) === 'PRINTED'
            ? (firstChoice(so.Handle_Colour) || '')
            : (firstChoice(so.Sidepatty_Colour) || '');
    }
    if (batchType === 'ROLLS TO BOTTOMPATTY SHEETS') {
        return firstChoice(so.Handle_Colour) || firstChoice(so.Sidepatty_Colour) || '';
    }
    // A model number is printed after production, not cut into the sheet, so what
    // comes off this machine is plain white virgin stock whatever model the order
    // names. Bag_Colour holds the model on those lines -- reading it here painted
    // the sheet in a model number, which is not a colour at all.
    if (SHEET_TYPES.has(batchType) && isModelNumberSheet(so)) return 'WHITE';
    return firstChoice(so.Bag_Colour) || '';
};

// --- Quantity normalisation (pieces -> kg) ---
// Weight-based batches allocate against roll/finished stock measured in kg, but a
// STITCHING sheet sub-order's Quantity is often a piece COUNT, not kg
// (Quantity_Type = 'PIECES'). Convert it to kg from the sheet geometry so the
// numbers are comparable. Mass of one sheet (kg) = L(in) * W(in) * GSM /
// (1550 * 1000) — 1550 in² = 1 m², so this divisor is the in²->kg constant
// (the formula's "yards" label is trade shorthand; the dims are inches). Total
// kg = piece count * per-sheet mass.
const PIECE_TO_KG_DIVISOR = 1550 * 1000;

const sheetPiecesToKg = (batchType, so) => {
    const dims = parseSheetSize(so.Sheet_Size);
    const gsm = num(so.Bag_GSM);
    if (!dims || !gsm) return null;        // geometry missing -> can't convert
    // A bag is not one sheet: OUTPUT_REQUIREMENTS says how many it takes (a
    // stitching bag needs a front and a back, unless the sheet is cut double), and
    // the roll must cover all of them.
    const perBag = sheetsPerBag(so, OUTPUT_TYPE[batchType]) ?? 1;
    const [w, h] = dims;
    return num(so.Quantity) * perBag * (w * h * gsm) / PIECE_TO_KG_DIVISOR;
};

// How many bag faces come off one sheet. A face is the bag's width by its height
// plus an inch for stitching, and the sheet is filled with as many as fit, either
// way round. This is what decides how many sheets a bag takes:
//   16x19 sheet, 16x18 bag -> 1 face  -> two sheets per bag, front and back
//   20x15 sheet, 10x14 bag -> 2 faces -> one sheet covers both faces
//   16x22 sheet,  8x10 bag -> 4 faces -> one sheet makes two whole bags
// The last is what the multicolour machine is fed, but nothing here depends on
// the print type: the sheet size says how many bags come off it.
export const facesPerSheet = (so) => {
    const dims = parseSheetSize(so.Sheet_Size);
    const bw = num(so.Bag_Width), bh = num(so.Bag_Height);
    if (!dims || !bw || !bh) return 1;
    const faceW = bw, faceH = bh + 1;
    const fit = (sw, sh) => Math.floor((sw + 1e-6) / faceW) * Math.floor((sh + 1e-6) / faceH);
    return Math.max(1, fit(dims[0], dims[1]), fit(dims[1], dims[0]));
};

// Sheets one bag needs: the faces the bill of materials calls for, divided by the
// faces a sheet yields. A requirement below two is a plain sheet order rather than
// a two-sided bag, and is left alone.
export const sheetsPerBag = (so, outputType) => {
    const configured = perBagRequirement(so, outputType);
    if (configured == null) return null;
    if (configured < 2) return configured;
    return configured / facesPerSheet(so);
};

// A STITCHING order quoted in pieces feeds a kg-based sheet batch only after a
// pieces -> kg conversion from sheet geometry. Side/bottom patty are kg-based too
// but convert from their own strip geometry (pattyKg), so they're excluded here.
export const needsPieceConversion = (batchType, so) =>
    !HANDLE_TYPES.has(batchType) &&
    batchType !== 'ROLLS TO SIDEPATTY' &&
    norm(so.Model) === 'STITCHING' &&
    norm(so.Quantity_Type) === 'PIECES';

// True when a sub-order needs the pieces -> kg conversion but can't be converted
// because its Bag_GSM (or sheet geometry) is missing — surfaced to the operator
// rather than silently mis-allocated.
export const cannotConvertQty = (batchType, so) =>
    needsPieceConversion(batchType, so) && sheetPiecesToKg(batchType, so) == null;

// --- Piece-batch quantities: bags → finished pieces → bundles ---
// Handles are produced per finished bag and stocked in fixed-size bundles, so a
// handle sub-order's requirement is (bags * 2) / bundle-size.
export const BUNDLE_SIZE = {
    'ROLLS TO HANDLES': 100,
    'ROLLS TO PRESSING HANDLES': 100
};
const PIECES_PER_BAG = {
    'ROLLS TO HANDLES': 2,
    'ROLLS TO PRESSING HANDLES': 2
};

// Number of finished bags a piece-type sub-order covers. HANDLE-model orders quote
// the total cloth weight (kg); back the count out from one bag's flat-cloth mass —
// the piece is Bag_Width × (Bag_Height*2 + 2)″ (the HANDLE-bag layout, matching the
// +2″ roll-width allowance). Everything else quotes the bag-piece count directly.
// Returns null when a weight order lacks the geometry to size it.
const bagPieces = (so) => {
    // A HANDLE line quoted in pieces (the BOPP multicolour handle bag is sold by
    // the piece) already states its bag count; only a kg line is backed out.
    if (norm(so.Model) === 'HANDLE' && norm(so.Quantity_Type) !== 'PIECES') {
        const w = num(so.Bag_Width), h = num(so.Bag_Height), gsm = num(so.Bag_GSM);
        if (!w || !h || !gsm) return null;
        const massPerPiece = (w * (h * 2 + 2) * gsm) / PIECE_TO_KG_DIVISOR;
        return massPerPiece > 0 ? num(so.Quantity) / massPerPiece : null;
    }
    // A piece-quoted order states its bag count outright. A weight-quoted one has
    // to be divided by a bag's cloth mass, and only the caller knows how to work
    // that out, so say "unknown" rather than reading the kilos as a bag count --
    // that turned a 500 kg line into an order for 500 bags.
    return norm(so.Quantity_Type) === 'WEIGHT (KG)' ? null : num(so.Quantity);
};

// Bags a sub-order covers, for callers that want to show the count a weight-quoted
// order works out to. null when the geometry to derive it is missing.
export const bagPieceCount = (so) => bagPieces(so);

// A handle order that can't be sized (a weight order missing bag geometry).
export const cannotSizePieces = (batchType, so) =>
    HANDLE_TYPES.has(batchType) && bagPieces(so) == null;

// The exact fields a flagged sub-order is missing, so the operator is told which
// cell to fill rather than a generic list. Returns [] when nothing is missing.
export const missingInfoFields = (batchType, so) => {
    const gone = [];
    if (SHEET_TYPES.has(batchType) && needsPieceConversion(batchType, so)) {
        // Sheet size is entered per sub-order (it is not the bag size — it carries
        // its own stitching/gusset allowance), and is what pieces -> kg needs.
        if (!parseSheetSize(so.Sheet_Size)) gone.push('sheet size');
        if (!num(so.Bag_GSM)) gone.push('bag GSM');
    }
    if (HANDLE_TYPES.has(batchType) && bagPieces(so) == null) {
        if (!num(so.Bag_Width)) gone.push('bag width');
        if (!num(so.Bag_Height)) gone.push('bag height');
        if (!num(so.Bag_GSM)) gone.push('bag GSM');
    }
    if (batchType === 'ROLLS TO SIDEPATTY' && pattyDims(so) == null) {
        const printed = norm(so.Sidepatty_Colour) === 'PRINTED';
        if (!num(so.Sidepatty_Width)) gone.push('side-patty width');
        if (!num(so.Bag_Width)) gone.push('bag width');
        if (!printed) {
            if (!num(so.Bag_Height)) gone.push('bag height');
            if (!num(so.Sidepatty_GSM)) gone.push('side-patty GSM');
        }
    }
    return [...new Set(gone)];
};

// A patty order missing the info needed to size it (strip width, bag dims, GSM).
export const cannotSizePatty = (batchType, so) =>
    (batchType === 'ROLLS TO SIDEPATTY' && (pattyDims(so) == null || bagPieces(so) == null))
    || (batchType === 'ROLLS TO BOTTOMPATTY SHEETS' && bottomSheetCount(so) == null);

// Kg of roll a patty sub-order consumes: one gusset per bag, each strip weighing
// width × length × GSM / 1,550,000 kg. A roll of the chosen multiple width cuts
// into whole strips with no width waste, so roll kg needed == total strip kg.
const pattyKg = (so) => {
    const d = pattyDims(so);
    const bags = bagPieces(so);
    if (!d || bags == null) return 0;
    const perBag = perBagRequirement(so, d.kind) ?? 1;
    return bags * perBag * (d.width * d.length * num(d.gsm)) / PIECE_TO_KG_DIVISOR;
};

// --- Output counts: how many finished items a group actually needs ---
// Planning is done in kg (or bundles), but the floor thinks in pieces. The counts
// come from OUTPUT_REQUIREMENTS (items per bag) and PIECES_PER_BUNDLE (how the
// godown counts that form).
export const OUTPUT_COUNT_UNIT = {
    'ROLLS TO SHEETS': 'sheets',
    'ROLLS TO MODEL SHEETS': 'sheets',
    'ROLLS TO DCUT': 'bags',
    'ROLLS TO UCUT': 'bags',
    'ROLLS TO WCUT': 'bags',
    'ROLLS TO SIDEPATTY': 'bundles',
    'ROLLS TO BOTTOMPATTY SHEETS': 'sheets',
    'ROLLS TO HANDLES': 'bundles',
    'ROLLS TO PRESSING HANDLES': 'pieces'
};

// Cloth mass of ONE finished bag, used to back a bag count out of a weight-quoted
// order. Sheet batches multiply the sheet by however many the bag needs; cut bags
// use their flat blank. null when the geometry is missing.
const bagClothKg = (batchType, so) => {
    if (SHEET_TYPES.has(batchType)) {
        const dims = parseSheetSize(so.Sheet_Size);
        const gsm = num(so.Bag_GSM);
        const perBag = sheetsPerBag(so, OUTPUT_TYPE[batchType]);
        if (!dims || !gsm || !perBag) return null;
        return perBag * (dims[0] * dims[1] * gsm) / PIECE_TO_KG_DIVISOR;
    }
    if (batchType === 'ROLLS TO DCUT') {
        const w = num(so.Bag_Width), h = num(so.Bag_Height), gsm = num(so.Bag_GSM);
        if (!w || !h || !gsm) return null;
        // Flat blank = bag width × (both faces + the same allowance the roll-width
        // match uses): +2″ for a HANDLE bag, +4″ for a D-cut.
        const flat = norm(so.Model) === 'HANDLE' ? h * 2 + 2 : h * 2 + 4;
        return (w * flat * gsm) / PIECE_TO_KG_DIVISOR;
    }
    return null;
};

// Finished bags a sub-order covers: piece-quoted orders state it, weight-quoted
// ones are divided by one bag's cloth.
const bagCount = (batchType, so) => {
    if (norm(so.Quantity_Type) === 'PIECES') return num(so.Quantity);
    const per = bagClothKg(batchType, so);
    if (per > 0) return num(so.Quantity) / per;
    return bagPieces(so);          // HANDLE-model weight orders size themselves
};

// Finished items a sub-order needs, in the unit its output form is stocked in:
// bags × the per-bag requirement, divided into bundles where the godown counts in
// bundles. Returns { count, exact } — `exact` is false when the bag count had to
// be backed out of a weight-quoted order — or null when it can't be derived.
export const outputCount = (batchType, so, rate) => {
    // Bottom-patty sheets are counted from the cutting geometry -- so many strips
    // to a sheet -- rather than by a per-bag requirement.
    if (batchType === 'ROLLS TO BOTTOMPATTY SHEETS') {
        const sheets = bottomSheetCount(so);
        if (sheets == null) return null;
        return {
            count: withOverage(batchType, sheets, rate) * (num(so._share) || 1),
            exact: norm(so.Model) !== 'HANDLE'
        };
    }
    const outType = outputTypeFor(batchType, so);
    const perBag = SHEET_TYPES.has(batchType)
        ? sheetsPerBag(so, outType)
        : perBagRequirement(so, outType);
    if (perBag == null) return null;
    const bags = bagCount(batchType, so);
    if (bags == null) return null;
    const perBundle = PIECES_PER_BUNDLE[norm(outType)] || 1;
    return {
        count: withOverage(batchType, (bags * perBag) / perBundle, rate) * (num(so._share) || 1),
        exact: norm(so.Quantity_Type) === 'PIECES'
    };
};

// Roll the per-sub-order counts up to a group: the total, whether every part of it
// is exact, and how many sub-orders could not be counted at all.
export const groupOutputCount = (batchType, subOrders, rate) => {
    let count = 0, exact = true, unknown = 0;
    for (const so of subOrders) {
        const c = outputCount(batchType, so, rate);
        if (!c) { unknown += 1; exact = false; continue; }
        count += c.count;
        if (!c.exact) exact = false;
    }
    return { count, exact, unknown, unit: OUTPUT_COUNT_UNIT[batchType] || 'pieces' };
};

// The quantity a sub-order contributes to its group's requirement, in the unit the
// batch allocates in (bundles for handle batches, kg otherwise). Side/bottom patty
// convert their strip geometry to kg; a STITCHING sheet order quoted in pieces is
// converted to kg; everything else as-is.
export const effectiveQty = (batchType, so, rate) =>
    withOverage(batchType, orderedQty(batchType, so), rate) * (num(so._share) || 1);

// What the orders themselves call for, before any production allowance.
const orderedQty = (batchType, so) => {
    if (HANDLE_TYPES.has(batchType)) {
        const bags = bagPieces(so);
        if (bags == null) return 0;   // un-sizable -> flagged, contributes nothing
        const perBag = perBagRequirement(so, OUTPUT_TYPE[batchType]) ?? PIECES_PER_BAG[batchType];
        const d = HANDLE_DIMS[batchType];
        return bags * perBag * (d.width * d.height * d.gsm) / PIECE_TO_KG_DIVISOR;
    }
    if (batchType === 'ROLLS TO SIDEPATTY') return pattyKg(so);
    if (batchType === 'ROLLS TO BOTTOMPATTY SHEETS') {
        const dims = bottomSheetDims(so);
        const sheets = bottomSheetCount(so);
        if (!dims || sheets == null) return 0;   // un-sizable -> flagged, contributes nothing
        return sheets * (dims.sheetW * dims.sheetH * num(dims.gsm)) / PIECE_TO_KG_DIVISOR;
    }
    if (needsPieceConversion(batchType, so)) {
        const kg = sheetPiecesToKg(batchType, so);
        if (kg != null) return kg;
    }
    // A D-cut or HANDLE line quoted in pieces is cut from a roll weighed in kg:
    // pieces x one bag's flat cloth (the owner's costing formula). Reading the
    // count as kg turned 4,000 handle bags into a 4,000 kg roll requirement.
    if (batchType === 'ROLLS TO DCUT' && norm(so.Quantity_Type) === 'PIECES') {
        const per = bagClothKg(batchType, so);
        if (per > 0) return num(so.Quantity) * per;
    }
    return num(so.Quantity);
};

// --- Qualification: does this sub-order need the chosen output? ---
// Centralised so the factory's real rules are a one-place edit. A sub-order can
// satisfy several types (e.g. a STITCHING bag needs a body AND a side-patty).
// A model-number sheet: a non-woven stitching bag printed with the customer's
// model number. It cuts exactly like a plain sheet, but the finished sheet is
// stocked as MODEL NUMBER SHEET (one item code per model), so these sub-orders
// go to ROLLS TO MODEL SHEETS *instead of* ROLLS TO SHEETS, never both.
export const isModelNumberSheet = (so) =>
    norm(so.Material) === 'NON-WOVEN' &&
    norm(so.Model) === 'STITCHING' &&
    norm(so.Print) === 'MODEL NUMBER';

export const typeNeedsSubOrder = (batchType, so) => {
    const model = norm(so.Model);
    switch (batchType) {
        case 'ROLLS TO DCUT': return model === 'DCUT' || model === 'HANDLE';
        case 'ROLLS TO UCUT': return model === 'UCUT';
        case 'ROLLS TO HANDLES': return model === 'STITCHING' && !usesStick(so);
        case 'ROLLS TO PRESSING HANDLES': return model === 'HANDLE';
        // Model-number orders included: they are sheets, and the difference is in
        // what can answer them, not in what the machine does.
        case 'ROLLS TO SHEETS': return model === 'STITCHING' || model === 'PLAIN';
        case 'ROLLS TO MODEL SHEETS': return isModelNumberSheet(so);
        // ROLLS TO SIDEPATTY makes the bag's single gusset: a side patty, or a
        // bottom patty when the side patty is PRINTED. Either way needs a width.
        case 'ROLLS TO SIDEPATTY':
            return isSet(so.Sidepatty_Width);
        // A printed side patty is a bottom patty, and those come off a sheet.
        case 'ROLLS TO BOTTOMPATTY SHEETS':
            return isSet(so.Sidepatty_Width) && norm(so.Sidepatty_Colour) === 'PRINTED';
        default: return false;
    }
};

// The attributes that define a group / item-code. For side-patty batches the
// relevant colour/gsm/width live on the Sidepatty_* fields, otherwise the Bag_*
// fields. Material always comes from Roll_Material.
export const groupAttrs = (batchType, so) => {
    if (batchType === 'ROLLS TO SIDEPATTY') {
        // Group / output identity is the finished patty (its strip width + GSM +
        // colour). `rollWidth` is the raw roll the job cuts from (a multiple of the
        // strip width) — matched against stock separately from the output width.
        const d = pattyDims(so);
        const printed = norm(so.Sidepatty_Colour) === 'PRINTED';
        return {
            material: 'NW REGULAR',
            colour: (printed ? so.Handle_Colour : so.Sidepatty_Colour) || '',
            gsm: d ? d.gsm : (printed ? '110' : (so.Sidepatty_GSM || '')),
            width: d ? String(d.width) : '',
            rollWidth: typeof so._rollWidth === 'number'
                ? String(so._rollWidth)
                : (d ? String(exactMultipleRollWidth(d.width, d.rolls) ?? '') : ''),
            // Below 1 only for a roll off the shelf that leaves an edge: see
            // pattyShelfRollWidth. allocateStock asks for that much more roll.
            ...(typeof so._rollWidth === 'number' && d
                ? { rollYield: pattyRollYield(d.width, so._rollWidth) }
                : {})
        };
    }
    // Both handle types are fixed-spec: NW REGULAR, 90 GSM, cut 2″ × 13″ from a 2″
    // slit roll. Only the colour varies.
    if (HANDLE_TYPES.has(batchType)) {
        const d = HANDLE_DIMS[batchType];
        return {
            material: 'NW REGULAR',
            colour: firstChoice(so.Handle_Colour) || firstChoice(so.Sidepatty_Colour),
            gsm: String(d.gsm),
            // The weights this handle may be cut from, best first. relevantStock
            // reads it; everything else still sees the nominal 90.
            rollGsmChoices: HANDLE_GSM_PREFERENCE,
            width: String(d.width),
            height: String(d.height),
            // The handle machine runs a 2″ slit roll: a handle is not cut down from
            // a wide roll the way a bag is. Without this the roll width was left
            // free and a job could be issued a 17″ roll it cannot use.
            rollWidth: String(d.width)
        };
    }
    // Bottom-patty sheets are grouped by the roll they are cut from, and stocked at
    // their own sheet size. The patty is printed to match the bag's handle, so the
    // handle colour is the sheet's colour.
    if (batchType === 'ROLLS TO BOTTOMPATTY SHEETS') {
        const dims = bottomSheetDims(so);
        return {
            material: 'NW REGULAR',
            colour: so.Handle_Colour || so.Sidepatty_Colour || '',
            gsm: dims ? dims.gsm : '110',
            width: dims ? String(dims.rollWidth) : '',
            finishedWidth: dims ? String(dims.sheetW) : '',
            finishedHeight: dims ? String(dims.sheetH) : ''
        };
    }

    // A model-number sheet is stocked under the customer's model number, which the
    // sub-order carries in Bag_Colour (e.g. K10), so finished stock is searched for
    // on that. Nothing is printed with a model number on a coloured roll: the raw
    // material is plain white NW VIRGIN, cut to the width the sheet size needs.
    if (SHEET_TYPES.has(batchType) && isModelNumberSheet(so)) {
        const rw = requiredRollWidth(batchType, so);
        return {
            // The job is the machine set to a white NW VIRGIN roll. The model
            // number belongs to the sheets that come off it, not to the roll, so it
            // stays off the group and is matched per sub-order in allocateStock.
            material: 'NW VIRGIN',
            colour: 'WHITE',
            gsm: so.Bag_GSM || '',
            width: typeof rw === 'number' ? String(rw) : '',
            // What answers an order in this job outright: a sheet already printed
            // with its model, or -- for the plain orders sharing the same white roll
            // -- a plain sheet. finishedBySize keys both sides on colour, and a
            // model number sits in the colour field, so each line can only be
            // answered by stock that carries its own model or its own colour.
            finishedTypes: ['MODEL NUMBER SHEET', 'SHEET'],
            finishedType: 'MODEL NUMBER SHEET',
            // Ready model sheets carry a model and a size of their own; neither
            // constrains the group.
            finishedColour: null,
            finishedWidth: null,
            finishedHeight: null,
            rollColour: 'WHITE',
            // Failing ready model sheets, a plain white sheet of the same size can
            // be printed into one. Either sheet type will do -- what matters is
            // that it is white NW VIRGIN and the right size.
            blank: {
                types: ['SHEET', 'MODEL NUMBER SHEET'],
                material: 'NW VIRGIN',
                colour: 'WHITE',
                gsm: so.Bag_GSM || '',
                width: null,
                height: null
            }
        };
    }

    // Roll-width types group by the required roll width, not the bag/sheet size, so
    // every sub-order cuttable from the same roll lands in one job.
    if (ROLL_WIDTH_TYPES.has(batchType)) {
        const rw = requiredRollWidth(batchType, so);
        const base = {
            material: so.Roll_Material || '',
            colour: firstChoice(so.Bag_Colour),
            gsm: so.Bag_GSM || '',
            width: typeof rw === 'number' ? String(rw) : ''
        };
        // A sheet batch cuts one roll width into several sheet lengths, so the
        // group has no single finished size. Ready sheets are matched per size
        // instead, in allocateStock -- see finishedBySize.
        if (SHEET_TYPES.has(batchType)) return { ...base, finishedWidth: null, finishedHeight: null };
        // The same holds for D-cut: the group's width is the 45" roll, and a ready
        // bag is 16x20. Inheriting it looked for 45"-wide bags and found none, so
        // no D-cut batch was ever offered ready stock (batch 90). A D-cut job can
        // also hold HANDLE-model orders, answered by HANDLE BAG stock; each line is
        // still matched on its own type and size in finishedBySize.
        if (batchType === 'ROLLS TO DCUT') {
            return { ...base, finishedTypes: ['DCUT BAG', 'HANDLE BAG'], finishedWidth: null, finishedHeight: null };
        }
        return base;
    }
    return {
        material: so.Roll_Material || '',
        colour: firstChoice(so.Bag_Colour),
        gsm: so.Bag_GSM || '',
        width: so.Bag_Width || ''
    };
};

// The output item Type a sub-order produces. Most batch types have a single
// output, but a ROLLS TO DCUT batch yields DCUT BAG or HANDLE BAG by bag model.
export const outputTypeFor = (batchType, so) => {
    if (batchType === 'ROLLS TO DCUT') return norm(so.Model) === 'HANDLE' ? 'HANDLE BAG' : 'DCUT BAG';
    // A ROLLS TO SIDEPATTY job yields a bottom patty when the side patty is PRINTED,
    // otherwise a side patty (one gusset per bag). PRINTED / non-PRINTED orders land
    // in separate groups, so each job is homogeneous.
    if (batchType === 'ROLLS TO SIDEPATTY') return norm(so.Sidepatty_Colour) === 'PRINTED' ? 'BOTTOMPATTY' : 'SIDEPATTY';
    return OUTPUT_TYPE[batchType];
};

// The finished article's own measurements, for the sub-order's output.
//
// One rule, used twice: the completion form resolves an item code with it, and
// batch creation checks ahead of time that the code exists. Two implementations
// would eventually disagree, and the failure would be a job that cannot be closed
// at the one moment somebody is standing at a machine waiting to close it.
//
// A side patty weighs what the roll it is cut from weighs. The order's GSM only
// chooses the roll; when a different one goes on the machine -- job 25-255 was
// given an 80 GSM roll for a 110 GSM order because none was on the shelf -- the
// strips are 80 GSM, and booking them as 110 put a third more weight on the books
// than the roll ever held. A bottom patty is the exception: the catalogue stocks
// it at 90 whatever it came off.
const pattyGsmOnRoll = (d, rollGsm) =>
    (d.kind === 'SIDEPATTY' && num(rollGsm) > 0 ? String(num(rollGsm)) : d.gsm);

// How much a sub-order's planned kg of patty changes once it is cut from the roll
// actually assigned: 80/110 for job 25-255. 1 wherever the weight does not follow
// the roll, or either weight is unknown.
export const rollWeightFactor = (batchType, so, rollGsm) => {
    if (norm(batchType) !== 'ROLLS TO SIDEPATTY') return 1;
    const d = pattyDims(so);
    if (!d || !(num(d.gsm) > 0)) return 1;
    return num(pattyGsmOnRoll(d, rollGsm)) / num(d.gsm);
};

// Returns null when the geometry cannot be worked out -- a missing sheet size, a
// patty with no bag width. Null means "cannot say", which callers must treat as a
// reason to stop, never as permission to guess.
//
// `rollGsm` is the weight of the roll the job was actually given, where that is
// known. A side patty is the roll's fabric in a strip, so it weighs what the roll
// weighs: see rollWeightFactor.
export const outputDims = (batchType, so, rollGsm = null) => {
    const type = norm(batchType);
    if (type === 'ROLLS TO SHEETS' || type === 'ROLLS TO MODEL SHEETS') {
        const m = String(so?.Sheet_Size ?? '').toLowerCase().match(/(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)/);
        return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
    }
    if (type === 'ROLLS TO BOTTOMPATTY SHEETS') {
        const d = bottomSheetDims(so);
        return d ? { w: num(d.sheetW), h: num(d.sheetH) } : null;
    }
    if (type === 'ROLLS TO SIDEPATTY') {
        // The strip: as wide as the gusset, as long as the run that wraps the bag.
        // Both are on the item code -- a 6x40 side patty and a 6x54 are different
        // articles -- so both have to be known before one can be named. The GSM
        // travels with it because a bottom patty is 90 throughout the catalogue
        // whatever weight of roll it was cut from.
        const d = pattyDims(so);
        if (!d) return null;
        return { w: num(d.width), h: num(d.length), gsm: pattyGsmOnRoll(d, rollGsm) };
    }
    // A handle is one fixed strip whatever bag it goes on. Its lines carry no size
    // of their own, but the article still has one, and the code carries it.
    const handle = HANDLE_DIMS[type];
    if (handle) return { w: num(handle.width), h: num(handle.height) };
    const w = num(so?.Bag_Width), h = num(so?.Bag_Height);
    return w > 0 && h > 0 ? { w, h } : null;
};

// Everything that identifies the item code a sub-order's output belongs to. The
// specification comes from the roll it is cut from, which is why it takes the
// assigned stock rather than reading the order: a job cut from an ivory roll
// produces ivory bags whatever the order said.
export const outputCodeSpec = (batchType, so, roll) => {
    const type = outputTypeFor(batchType, so);
    const dims = outputDims(batchType, so, roll?.gsm);
    if (!type || !dims) return null;
    return {
        type,
        material: roll?.material ?? null,
        colour: roll?.colour ?? null,
        // A patty's size carries its weight; everything else weighs what its roll does.
        gsm: dims.gsm ?? roll?.gsm ?? null,
        w: dims.w,
        h: dims.h
    };
};

// One string per distinct article, for comparing a requirement against a
// catalogue without caring how either was spelled.
export const codeKey = (spec) => [
    norm(spec?.type), norm(spec?.material), norm(spec?.colour), norm(spec?.gsm),
    num(spec?.w), num(spec?.h)
].join(' | ');

// The output item codes a plan will need, and which of them the catalogue does not
// have yet.
//
// Asked before the jobs are created, because the alternative is asking at the very
// end: an operator finishes a run, opens the completion form, and cannot book what
// they made because nobody catalogued the article. Worse, until the exact-match
// fix the app did not even ask -- it filed the output under a similar-looking code
// and the shortfall vanished with it.
//
// The specification comes from the roll each group was actually assigned, not from
// the order, because that is what the completion form will use.
export const missingOutputCodes = (batchType, groups, itemCodes) => {
    const byId = new Map((itemCodes || []).map((ic) => [num(ic.id), ic]));
    const have = new Set((itemCodes || []).map((ic) => codeKey({
        type: ic.Type, material: ic.Material, colour: ic.Colour,
        gsm: ic.GSM, w: ic.Width_Inches_, h: ic.Height_Inches_
    })));
    const wanted = new Map();
    for (const g of groups || []) {
        // Nothing is cut, so nothing is produced: a group met entirely from
        // finished stock needs no output code at all.
        if (!(num(g.outputQty) > 0)) continue;
        // Only ever the roll: what the job cuts decides what comes off it.
        const rollCode = byId.get(num((g.picks || []).find((p) => p.source === 'roll')?.codeId))
            || byId.get(num(g.rollCodeId));
        const roll = rollCode
            ? { material: rollCode.Material, colour: rollCode.Colour, gsm: rollCode.GSM }
            : { material: g.attrs?.material, colour: g.attrs?.colour, gsm: g.attrs?.gsm };
        for (const so of g.fulfilled || []) {
            const spec = outputCodeSpec(batchType, so, roll);
            // Geometry that cannot be worked out is already reported as missing
            // information; it is not a missing code and must not be listed as one.
            if (!spec) continue;
            const key = codeKey(spec);
            if (have.has(key)) continue;
            const seen = wanted.get(key);
            if (seen) { seen.count += 1; seen.subOrders.push(so); continue; }
            wanted.set(key, { key, spec, count: 1, subOrders: [so], label: codeLabel(spec) });
        }
    }
    return [...wanted.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
};

// The missing codes as two CSVs for Grist's import: the codes first, then the
// Inventory_Items rows that stock is booked against, one per code. Completion
// books output onto an item, never onto a bare code, so a code alone still
// leaves the floor unable to book what it made.
//
// Codes: only the data columns. Item_Code is a formula there and writes itself
// from them.
export const MISSING_CODES_CSV_HEADERS = ['Type', 'Material', 'Colour', 'GSM', 'Width_Inches_', 'Height_Inches_'];
const csvSize = (v) => (isSet(v) && num(v) > 0 ? String(num(v)) : '');
const codeCells = (spec) => [spec.type, spec.material, spec.colour, spec.gsm, csvSize(spec.w), csvSize(spec.h)];
export const missingCodesCsvRows = (missing) => (missing || []).map(({ spec }) => codeCells(spec));

// Items: Item_Code is a reference, and Grist matches it on import by the code's
// text -- so it is written here exactly as the Item_Code formula will write it
// from the codes CSV above, and resolves once that has been imported.
export const MISSING_ITEMS_CSV_HEADERS = ['Item_ID', 'Item_Code'];
export const missingItemsCsvRows = (missing) => (missing || []).map(({ spec }) => [
    itemIdFor(spec), itemCodeText(spec)
]);

// Inventory_Item_Codes.Item_Code, as its formula writes it.
const itemCodeText = (spec) => {
    const [type, material, colour, gsm, w, h] = codeCells(spec);
    return `${type} - ${material} - ${colour} - ${gsm}GSM (${h ? `${w}x${h}` : w})`;
};

// The godown's way of naming a finished item: SHEET_NW_REGULAR_IVORY_110_14X21,
// a 4.5" patty as 4_5. A model-number sheet is named for its model alone --
// MODELSHEET_K9_16X19 -- since it is always white NW VIRGIN. A 16x21 one is the
// sheet for a 16x19 stick bag, and the godown says so: MODELSHEET_W1_16X21_STICK.
// The code has no field for it; the size is the only thing that carries it.
export const itemIdFor = (spec) => {
    const [type, material, colour, gsm, w, h] = codeCells(spec);
    const size = h ? `${w}x${h}` : w;
    const parts = norm(type) === 'MODEL NUMBER SHEET'
        ? ['MODELSHEET', colour, size, ...(w === '16' && h === '21' ? ['STICK'] : [])]
        : [type, material, colour, gsm, size];
    return parts.join('_').toUpperCase().replace(/[\s.]+/g, '_');
};

// The catalogue's own way of writing a code, so what the review asks for can be
// pasted straight into Inventory_Item_Codes and recognised.
export const codeLabel = (spec) => `${spec.type} - ${spec.material} - ${spec.colour}`
    + ` - ${spec.gsm}GSM (${num(spec.w)}x${num(spec.h)})`;

// Group key: roll-width batches group purely by material + roll width + colour +
// gsm, so every output (e.g. DCUT and HANDLE bags) cuttable from the same roll
// shares one job. Output products are split out later, at completion, by model.
export const groupKeyFor = (batchType, so) => {
    const a = groupAttrs(batchType, so);
    return [norm(a.material), norm(a.width), norm(a.colour), norm(a.gsm)].join(' | ');
};

// Find an Inventory_Item_Codes row of the given output Type whose mapped
// attributes match the group. Returns the row id or null. `outputType` overrides
// the batch's default output type (used for per-model DCUT/HANDLE bags).
export const softMatchItemCode = (attrs, itemCodes, batchType, outputType) => {
    const wantType = outputType || OUTPUT_TYPE[batchType];
    const wantMat = MATERIAL_MAP[norm(attrs.material)] || null;
    const hit = itemCodes.find((ic) =>
        norm(ic.Type) === norm(wantType) &&
        (wantMat ? norm(ic.Material) === norm(wantMat) : true) &&
        norm(ic.Colour) === norm(attrs.colour) &&
        norm(ic.GSM) === norm(attrs.gsm) &&
        norm(ic.Width_Inches_) === norm(attrs.width)
    );
    return hit ? hit.id : null;
};

// Available stock relevant to a group, split into finished (output-form) and raw
// rolls. `inventory` rows are joined summary rows: { itemId, codeId, type,
// material, colour, gsm, width, availWeight, availBundles }.
// Finished output and the rolls it is cut from usually share the group's
// attributes, but not always: a model-number sheet is stocked under the customer's
// model (its "colour") while the roll it comes from is plain white NW VIRGIN. The
// group therefore carries optional finished*/roll* overrides, and each side is
// matched against its own specification.
const matchesSpec = (r, spec) => {
    const wantMat = MATERIAL_MAP[norm(spec.material)] || null;
    // null means "not constrained here" -- a model sheet's colour is its model
    // number, matched per sub-order rather than across the whole job.
    return (wantMat ? norm(r.material) === norm(wantMat) : false)
        && (spec.colour == null || norm(r.colour) === norm(spec.colour))
        && norm(r.gsm) === norm(spec.gsm)
        && (spec.width == null || norm(r.width) === norm(spec.width))
        // Height only where the group asks for it: two model sheets can share a
        // width (16x18 and 16x19) and are different stock.
        && (!isSet(spec.height) || norm(r.height) === norm(spec.height));
};

const relevantStock = (attrs, inventory, batchType, outputType) => {
    // Every type is planned in kg, so stock is measured by weight -- a roll has no
    // bundle count, which is why a handle job could never draw on one before.
    const availOf = (r) => num(r.availWeight);
    // The stock that answers the order, which for model sheets is not the thing
    // the job makes -- see the note above MODEL_SHEET_MINIMUMS.
    const outType = norm(outputType || attrs.finishedType || OUTPUT_TYPE[batchType]);

    // Finished stock must match the output width too (a 16" sheet ≠ a 32" sheet).
    // Rolls: roll-width types match the group width (which IS the roll width);
    // side/bottom patty match a separate roll width (a multiple of the strip width)
    // carried on attrs.rollWidth; other types cut down wide rolls, so width is free.
    const requireRollWidth = ROLL_WIDTH_TYPES.has(batchType);
    const rollWidthWanted = isSet(attrs.rollWidth) ? attrs.rollWidth : (requireRollWidth ? attrs.width : null);

    // An override that is present but null means "not constrained by the group" --
    // a model sheet's colour and a sheet's size are matched per sub-order instead.
    // Only an absent override falls back to the group's own attribute.
    const override = (value, fallback) => (value === undefined ? fallback : value);
    const finishedSpec = {
        material: override(attrs.finishedMaterial, attrs.material),
        colour: override(attrs.finishedColour, attrs.colour),
        gsm: override(attrs.finishedGsm, attrs.gsm),
        width: override(attrs.finishedWidth, attrs.width),
        height: attrs.finishedHeight
    };
    const rollSpec = {
        material: override(attrs.rollMaterial, attrs.material),
        colour: override(attrs.rollColour, attrs.colour),
        gsm: override(attrs.rollGsm, attrs.gsm),
        width: rollWidthWanted
    };

    // Pressing handles are printed and cut as the bags are made, so there is no
    // finished stock of them to draw on -- only the roll.
    const stocked = batchType !== 'ROLLS TO PRESSING HANDLES';
    // A sheet job can hold model-number orders and plain ones at once -- they cut
    // the same roll -- so more than one kind of stock can answer it.
    const outTypes = new Set((attrs.finishedTypes || [outType]).map(norm));
    const finished = (stocked ? inventory : [])
        .filter((r) => outTypes.has(norm(r.type)) && matchesSpec(r, finishedSpec) && availOf(r) > 0)
        .map((r) => ({ ...r, avail: availOf(r) }))
        .sort((a, b) => b.avail - a.avail);
    // Blanks: stock that is already cut to size but not yet the finished article --
    // a plain white sheet a model number can still be printed onto. Only groups
    // that define one look for them.
    const blank = attrs.blank;
    const blankTypes = new Set((blank?.types || []).map(norm));
    const alternates = blank
        ? inventory
            .filter((r) => blankTypes.has(norm(r.type)) && matchesSpec(r, blank) && availOf(r) > 0)
            .map((r) => ({ ...r, avail: availOf(r) }))
            .sort((a, b) => b.avail - a.avail)
        : [];
    const rollsAt = (gsm) => inventory
        .filter((r) => norm(r.type) === 'ROLL' && matchesSpec(r, { ...rollSpec, gsm }) && availOf(r) > 0)
        .map((r) => ({ ...r, avail: availOf(r) }))
        .sort((a, b) => b.avail - a.avail);

    // Where a group can be cut from more than one weight of roll, the pools are
    // kept apart and offered in preference order, so a job is served entirely from
    // one of them. Mixing would leave the job holding fabric of two weights with
    // one item code to book its output against.
    const rollPools = (attrs.rollGsmChoices || [rollSpec.gsm]).map((gsm) => rollsAt(gsm));
    const rolls = rollPools.find((p) => p.length > 0) || [];

    return { finished, alternates, rolls, rollPools };
};

// Greedily take from a list of stock rows up to `need`. Returns the picks (with
// the amount taken and their `source`) and how much was covered. `source` is
// 'roll' (raw stock that must be produced) or 'finished' (ready output pulled
// from the godown) so the caller can split production output from finished stock.
const takeFrom = (stock, need, source) => {
    const picks = [];
    let covered = 0;
    for (const s of stock) {
        if (covered >= need) break;
        const take = Math.min(s.avail, need - covered);
        if (take > 0) { picks.push({ itemId: s.itemId, codeId: s.codeId, take, source }); covered += take; }
    }
    return { picks, covered };
};

// A job takes as many rolls as the work needs -- capping it would postpone a
// large order for ever, since a sub-order is fulfilled whole or not at all. Past
// this many the review says so, so the planner sees the machine time coming.
export const ROLLS_PER_JOB_NOTICE = 10;

// What a pile of rolls costs the machine, in stops.
//
// Counted in loads, not rolls. A sheet machine takes three 16" rolls side by side
// and runs them as one pass, so twelve rolls is four loads -- not twelve
// interruptions. Counting rolls made a job that had been *optimised* into full
// passes look like the worst job in the batch, which is exactly backwards.
//
// Machines that take one roll at a time have a per-run capacity of one, and there
// loads and rolls are the same number, as they always were.
export const machineLoads = (batchType, rollCount, rollWidth) => {
    const perRun = rollsPerRun(batchType, rollWidth);
    return perRun > 1 ? Math.ceil(num(rollCount) / perRun) : num(rollCount);
};

// Choosing which physical rolls a job gets.
//
// A roll leaves the shelf whole, so it belongs to exactly one job -- taking a
// slice and leaving the rest "available" let two jobs be handed the same roll.
//
// Oldest stock goes first, or it sits in the godown until the fabric is no use.
// Within one vintage the best fit wins: the smallest roll that covers what is
// left, so a 5 kg job does not open the heaviest roll on the shelf. Where no
// single roll covers it, the largest goes on -- fewest rolls, fewest changeovers.
const takeRolls = (stock, need, source) => {
    const left = stock.filter((s) => num(s.avail) > 0)
        .sort((a, b) => num(a.intakeAt) - num(b.intakeAt) || num(a.avail) - num(b.avail));
    const picks = [];
    let covered = 0;
    while (covered < need - 1e-9 && left.length > 0) {
        const oldest = num(left[0].intakeAt);
        const vintage = left.filter((s) => sameVintage(num(s.intakeAt), oldest));
        const remaining = need - covered;
        // `vintage` is already smallest-first, so the first roll that covers the
        // remainder is the best fit; failing that the heaviest makes most progress.
        const chosen = vintage.find((s) => num(s.avail) >= remaining - 1e-9) ?? vintage[vintage.length - 1];
        left.splice(left.indexOf(chosen), 1);
        // The whole roll is committed, however little of it this job will use.
        picks.push({
            itemId: chosen.itemId, codeId: chosen.codeId,
            take: Math.min(num(chosen.avail), remaining), source, whole: num(chosen.avail),
            // Carried through so the review can show which rolls were chosen by a
            // person rather than by the matcher.
            ...(chosen.manual ? { manual: true } : {})
        });
        covered += num(chosen.avail);
    }
    // Never report more covered than was asked for: the surplus goes back.
    return { picks, covered: Math.min(covered, need) };
};

// Split sub-orders (oldest first) into the prefix that fits within `capacity`
// and the remainder that must be postponed.
const splitByCapacity = (batchType, subOrders, capacity) => {
    const sorted = [...subOrders].sort(
        (a, b) => num(a.Factory_Updated_Date) - num(b.Factory_Updated_Date) || a.id - b.id
    );
    const fulfilled = [];
    const postponed = [];
    let used = 0;
    for (const so of sorted) {
        const qty = effectiveQty(batchType, so);
        if (used + qty <= capacity + 1e-6) { fulfilled.push(so); used += qty; }
        else postponed.push(so);
    }
    return { fulfilled, postponed };
};

// The same split, but with ready stock counted only against the orders of its own
// article. A roll makes any size; a ready 14x18 bag answers a 14x18 order and
// nothing else.
//
// Pooling the shelf into one capacity figure is what produced job 139-1269: a group
// of 12x18, 16x20, 14x18 and 16x18 orders had 15.4 kg of roll and 30 kg of ready
// bags across those sizes. The pooled 44 kg "fitted" the 12x18 and 16x20 orders,
// the 14x18 and 16x18 ones were postponed -- and then their bags were handed to
// the 12x18 order, which cannot use them, leaving it 18 kg short of roll.
//
// Each order, oldest first, takes from ready stock of its own article, then from
// the roll for whatever that leaves. It fits only if the roll can carry the rest.
// `finishedRows` must already be capped to the group's demand (finishedBySize).
// A group in which no order names an article has no sizes to match on, and is
// split as before.
const splitByStock = (batchType, subOrders, finishedRows, rollCapacity, mode = READY_KEY.FINISHED) => {
    const keyOf = (so) => readyKeyForSubOrder(batchType, so, mode);
    if (!subOrders.some(keyOf)) {
        const total = finishedRows.reduce((t, r) => t + num(r.avail), 0);
        return splitByCapacity(batchType, subOrders, num(rollCapacity) + total);
    }
    const readyLeft = new Map();
    for (const r of finishedRows) {
        const k = readyKeyForStock(r, mode);
        readyLeft.set(k, (readyLeft.get(k) || 0) + num(r.avail));
    }
    let rollLeft = num(rollCapacity);
    const sorted = [...subOrders].sort(
        (a, b) => num(a.Factory_Updated_Date) - num(b.Factory_Updated_Date) || a.id - b.id
    );
    const fulfilled = [];
    const postponed = [];
    for (const so of sorted) {
        const qty = effectiveQty(batchType, so);
        const k = keyOf(so);
        const fromReady = k ? Math.min(readyLeft.get(k) || 0, qty) : 0;
        const fromRoll = qty - fromReady;
        if (fromRoll <= rollLeft + 1e-6) {
            fulfilled.push(so);
            if (k) readyLeft.set(k, (readyLeft.get(k) || 0) - fromReady);
            rollLeft -= fromRoll;
        } else {
            postponed.push(so);
        }
    }
    return { fulfilled, postponed };
};

// Add whole rolls until the job holds a number that fills the machine.
//
// For fast-moving sizes -- and every sheet size (FILL_ANY_SIZE) -- and only from
// what is actually on the shelf: this
// hands the floor more fabric than the order needs, on the understanding that a
// full pass gets run and the surplus becomes stock of a size that sells. Doing it
// for a one-off size would just park a roll in a job that has no use for it.
//
// Rolls are added in the same order takeRolls chose them -- oldest vintage first --
// so filling the machine also moves the oldest fabric.
// Types whose machine is filled for any size, not only the fast-moving ones.
export const FILL_ANY_SIZE = new Set(['ROLLS TO SHEETS']);

const fillMachineRuns = (stock, picks, perRun, source) => {
    if (!(perRun > 1) || picks.length === 0) return picks;
    const short = (perRun - (picks.length % perRun)) % perRun;
    if (short === 0) return picks;
    const taken = new Set(picks.map((p) => p.itemId));
    const spare = stock
        .filter((r) => !taken.has(r.itemId) && num(r.avail) > 0)
        .sort((a, b) => num(a.intakeAt) - num(b.intakeAt) || num(a.avail) - num(b.avail));
    // Whatever is there, up to a full pass. Short of that the job runs as it is --
    // a roll that does not exist cannot be allocated.
    return [...picks, ...spare.slice(0, short).map((r) => ({
        itemId: r.itemId, codeId: r.codeId,
        // None of this weight answers the order; it is there to fill the machine.
        take: 0, source, whole: num(r.avail), fillsRun: true,
        ...(r.manual ? { manual: true } : {})
    }))];
};

// Run the 5-priority ladder for one group. Returns the allocation describing the
// job to create (if any) and which sub-orders are postponed.
// The size a finished article is stocked at, for one sub-order -- which is what
// makes one piece of ready stock interchangeable with another. A roll-width job
// cuts one roll into several of these, which is why finished stock cannot be
// pooled across the group: a roll makes any length, a ready 16x18 sheet does not
// become a 16x21 one.
//
// Read from the article's own dimensions, so every sized type answers -- not only
// sheets. It used to answer for sheet types alone and return null for everything
// else, and null makes finishedBySize give up and hand back every row unfiltered:
// any length of side patty could be drawn against any side-patty order. A 6x46
// strip cannot wrap a bag that needs 6x54; it is eight inches short. One batch
// drew 175 bundles that way before anyone noticed, and the orders it was meant to
// answer were left unanswered while looking satisfied.
//
// Normalised smaller x bigger, matching sizeOf below, so a strip catalogued one
// way round still meets stock catalogued the other.
const sizeKey = (d) => (d && num(d.w) > 0 && num(d.h) > 0
    ? `${Math.min(num(d.w), num(d.h))}x${Math.max(num(d.w), num(d.h))}`
    : null);

const outputSizeKey = (batchType, so) => sizeKey(outputDims(batchType, so));

// Cut each stock row down to what its own size is actually wanted for, so ready
// stock can only ever answer the sub-orders it fits. Rows of a size nobody ordered
// drop out entirely. Types without a size of their own are left as they were.
const sizeOf = (r) => `${Math.min(num(r.width), num(r.height))}x${Math.max(num(r.width), num(r.height))}`;

// Stock is matched on what makes one piece interchangeable with another. Size
// always counts; for model sheets the model counts too, since a K8 sheet is no use
// to an M11 order. `byModel` is off for blanks, which are plain white and become
// whichever model is printed on them.
// ONE rule for which ready stock may answer which order, and for how much of it,
// used by the planner when it reserves stock and by the floor when it pulls it.
// It lived in two places once. They agreed on the day they were written and had
// drifted by the time anyone looked: the planner knew a model number is stocked
// as the printed HALF sheet, the floor thought it was the run size, and a job
// that mixed the two would have gone to a shelf asking for the wrong article.
//
// `mode` says what is being matched:
//   'finished'  what answers an order outright and comes back as it is -- so the
//               article's own type, its own size, and for a model-number sheet
//               the model printed on it, since a K9 sheet is no use to an M11
//               order however alike the two look on a shelf.
//   'blank'     what can still be MADE into the order -- a plain white sheet a
//               model number is printed onto. Those are matched on the run size
//               and carry no model of their own yet, so neither is part of the key.
const READY_KEY = { FINISHED: 'finished', BLANK: 'blank' };

// The article one sub-order wants off the shelf. Null when its geometry cannot be
// worked out, which the caller must read as "cannot say", never as "anything".
export const readyKeyForSubOrder = (batchType, so, mode = READY_KEY.FINISHED) => {
    if (mode === READY_KEY.BLANK) return outputSizeKey(batchType, so);
    const model = SHEET_TYPES.has(batchType) && isModelNumberSheet(so);
    const size = model ? sizeKey(finishedSheetDims(so)) : outputSizeKey(batchType, so);
    if (!size) return null;
    const type = model ? 'MODEL NUMBER SHEET' : outputTypeFor(batchType, so);
    return `${norm(type)}|${model ? norm(firstChoice(so.Bag_Colour)) : ''}|${size}`;
};

// The same article, named from a physical thing on a shelf. Takes the shape the
// planner's stock rows use; the floor's item options are mapped onto it.
export const readyKeyForStock = (row, mode = READY_KEY.FINISHED) => {
    const size = sizeOf(row);
    if (mode === READY_KEY.BLANK) return size;
    const type = norm(row?.type);
    // Only a model-number sheet is identified by what is printed on it. Every
    // other article's colour is a colour, and keying on it would stop a white
    // sheet answering the line that asked for a white sheet.
    return `${type}|${type === 'MODEL NUMBER SHEET' ? norm(row?.colour) : ''}|${size}`;
};

// How much each article the orders want may be drawn from the shelf. Null when no
// sub-order has a size to go on at all -- the caller decides what to do with that,
// because "cannot say" is not the same answer for a planner as for a floor.
export const readyDemand = (batchType, subOrders, mode = READY_KEY.FINISHED, rate = null) => {
    const demand = new Map();
    let sized = false;
    for (const so of subOrders || []) {
        const k = readyKeyForSubOrder(batchType, so, mode);
        if (!k) continue;
        sized = true;
        demand.set(k, (demand.get(k) || 0) + effectiveQty(batchType, so, rate));
    }
    return sized ? demand : null;
};

// Cut each stock row down to what its own article is actually wanted for, so ready
// stock can only ever answer the sub-orders it fits. Rows of an article nobody
// ordered drop out entirely.
const finishedBySize = (rows, subOrders, batchType, mode = READY_KEY.FINISHED) => {
    const left = readyDemand(batchType, subOrders, mode);
    if (!left) return rows;
    const capped = [];
    for (const r of rows) {
        const k = readyKeyForStock(r, mode);
        const remaining = left.get(k) ?? 0;
        if (remaining <= 0) continue;
        const use = Math.min(r.avail, remaining);
        left.set(k, remaining - use);
        capped.push({ ...r, avail: use });
    }
    return capped;
};

// The width of the roll a group actually loads on the machine.
//
// Not always the group's `width`. A sheet or DCUT group is identified BY its roll
// width, so the two are the same; a patty group is identified by the strip it cuts
// -- 6" side patty, 4.5" bottom patty -- and the roll it comes off is a multiple
// of that, carried separately. Reading `width` for a patty group would have the
// machine hold ten 6" rolls where it holds five 12" ones.
// Types that are not identified by a roll width have none to give: a handle group
// carries the BAG's width, which is not a roll and must not be read as one.
export const groupRollWidth = (batchType, attrs) => {
    if (isSet(attrs?.rollWidth)) return num(attrs.rollWidth);
    return ROLL_WIDTH_TYPES.has(batchType) ? num(attrs?.width) : 0;
};

// The colour a group's roll has to be. Mirrors relevantStock's own resolution: an
// override that is present but null means the group does not constrain colour.
export const forcedRollColour = (attrs) =>
    (attrs?.rollColour === undefined ? attrs?.colour : attrs?.rollColour);

// Whether a roll may be put on a group by hand. Material, GSM and width are all
// negotiable -- a wider roll is slit down, a heavier GSM still makes the bag, and
// the catalogue spells materials in ways the matcher takes too literally. Colour
// is not: blue fabric does not become a red bag, so a colour that does not match
// is refused however it was chosen.
export const canForceRoll = (roll, attrs) => {
    const want = forcedRollColour(attrs);
    return !isSet(want) || norm(roll?.colour) === norm(want);
};

// A roll put on a job by hand, because the matcher found nothing and the person
// looking at the shelf knows a roll that will do -- a slightly wider one to slit
// down, a heavier GSM, a material the catalogue spells differently.
//
// It is not a special kind of pick: it is an ordinary roll that always sorts
// oldest, so takeRolls reaches for it before anything the matcher found, and it is
// committed whole and deducted from the same pool like any other. That is what
// keeps a hand-assigned roll from also being handed to a second job.
//
// Giving them all one intake makes them a single vintage, so best-fit still
// applies among them: assign three rolls for a small job and it opens the one that
// covers it, not the heaviest.
const FORCED_INTAKE = -1e12;
const withForcedRolls = (rolls, forced) => {
    if (!forced || forced.length === 0) return rolls;
    const rest = new Map(rolls.map((r) => [r.itemId, r]));
    const first = [];
    for (const r of forced) {
        const avail = num(r.avail ?? r.availWeight);
        if (avail <= 0) continue;
        // A roll the matcher also found must not appear twice.
        rest.delete(r.itemId);
        first.push({ ...r, avail, intakeAt: FORCED_INTAKE, manual: true });
    }
    return [...first, ...rest.values()];
};

export const allocateStock = (attrs, subOrders, inventory, batchType, outputType, forcedRolls, rate) => {
    const required = subOrders.reduce((s, so) => s + effectiveQty(batchType, so, rate), 0);
    const stockLists = relevantStock(attrs, inventory, batchType, outputType);
    // Of the weights this group may be cut from, the first that can cover the
    // whole requirement on its own -- so the preferred weight is cleared while it
    // can still do the job, and the next only takes over once it cannot. Failing
    // all of them, the preferred pool is used partially rather than skipped, which
    // is what keeps the older weight draining rather than stranding.
    const pools = stockLists.rollPools || [stockLists.rolls];
    // On usable weight, core allowance off, as everywhere a roll is judged enough.
    // A patty cut from a roll that leaves an edge gets only this share of the
    // roll's weight as patty; everywhere else the whole width is used.
    const rollYield = num(attrs?.rollYield) > 0 ? Math.min(num(attrs.rollYield), 1) : 1;
    const covers = (pool) => pool.reduce((t, r) => t + r.avail, 0) * rollYield / (1 + ROLL_CORE_ALLOWANCE) >= required - 1e-9;
    const chosenPool = pools.find(covers) || pools.find((p) => p.length > 0) || [];
    const rolls = withForcedRolls(chosenPool, forcedRolls);
    // Ready stock is size-specific; the roll it would otherwise be cut from is not.
    // A model-number group, wherever it was planned. Every sub-order in a group
    // agrees, because the group key separates them.
    const isModelSheets = SHEET_TYPES.has(batchType) && subOrders.some(isModelNumberSheet);
    const finished = finishedBySize(stockLists.finished, subOrders, batchType, READY_KEY.FINISHED);
    const alternates = finishedBySize(stockLists.alternates, subOrders, batchType, READY_KEY.BLANK);
    const finishedTotal = finished.reduce((s, r) => s + r.avail, 0);
    const rollsTotal = rolls.reduce((s, r) => s + r.avail, 0);
    // What the rolls can actually turn into output: their recorded weight less the
    // core allowance. Every test of whether the rolls are ENOUGH uses this, not the
    // shelf weight. Measured on shelf weight, a group whose rolls were short was
    // filled to the last kilo of roll and left with no allowance at all: job
    // 149-1374 was planned 99.75 kg of D-cut on 100.3 kg of roll, needed about
    // 104.7, and the floor asked for a roll that was not there.
    const usableRoll = (kg) => num(kg) * rollYield / (1 + ROLL_CORE_ALLOWANCE);
    const rollsUsable = usableRoll(rollsTotal);

    // Which models still need the press, and so a plate and a minimum run.
    //
    // A model already answered by sheets printed with it is finished work: nothing
    // is set up for it and it adds no floor. Every other model in the group does,
    // and they add up -- two models sharing the roll are still two setups. The
    // fewest kilos worth running, then, is the sum over the models that need one.
    //
    // Worked out for a set of orders and the ready stock matched to them, so a
    // partial job can charge the floor for the orders it keeps and not for the
    // ones it postpones: a model that is not being run needs no plate and no
    // minimum, and must not leave a roll on a job that prints nothing.
    const floorFor = (sos, fin) => {
        const printedByModel = new Map();
        for (const r of fin) {
            const m = norm(r.colour);
            printedByModel.set(m, (printedByModel.get(m) || 0) + r.avail);
        }
        const demandByModel = new Map();
        const needsRun = new Set();
        if (isModelSheets) {
            for (const so of sos) {
                if (!isModelNumberSheet(so)) continue;
                const m = norm(firstChoice(so.Bag_Colour));
                demandByModel.set(m, (demandByModel.get(m) || 0) + effectiveQty(batchType, so, rate));
            }
            for (const [m, want] of demandByModel) {
                if (want - (printedByModel.get(m) || 0) > 1e-9) needsRun.add(m);
            }
        }
        const floorByModel = isModelSheets
            ? modelSheetFloorKgByModel(sos, rate, needsRun)
            : new Map();
        let floorKg = 0;
        // What the floor adds to the roll, over and above what the group already owes.
        //
        // A plate is amortised by its own model's sheets and by nothing else. A model
        // number sharing a job with plain white orders -- same roll, same setup -- must
        // not have those orders counted towards its minimum: the roll has to cover the
        // plain orders AND a full run of the model. So the floor is charged per model
        // against that model's own open demand, and only the difference is added on
        // top. Treating it as a floor on the group total let a job of three plain
        // orders swallow the minimum whole and cut nothing extra at all.
        //
        // Open demand is what still has to go through the press: sheets already printed
        // with the model answer their orders off the shelf and were never going to be
        // run. The rest of the floor is surplus, and goes to the shelf for next time.
        let floorExtraKg = 0;
        for (const [m, kg] of floorByModel) {
            floorKg += kg;
            const open = Math.max((demandByModel.get(m) || 0) - (printedByModel.get(m) || 0), 0);
            floorExtraKg += Math.max(kg - open, 0);
        }
        // Carried onto the group so the review can name the run rather than leaving a
        // planner to wonder why the machine is asked for more than the orders.
        return {
            floorKg,
            floorExtraKg,
            // With the overage, because that is the run the machine is asked for and
            // the figure the job card gives the operator -- the review naming 2,000
            // where the tick list says 2,200 is two numbers for one run.
            floorSheets: isModelSheets
                ? Math.ceil(withOverage('ROLLS TO SHEETS', modelSheetMinimum(sos, needsRun), rate) - 1e-9)
                : 0,
            floorModels: needsRun.size
        };
    };
    const floorInfo = floorFor(subOrders, finished);
    const { floorExtraKg } = floorInfo;

    // Roll weight is asked for with the core allowance on top; the requirement
    // itself is untouched. A job still owes what it owed -- it is just given
    // enough fabric behind that figure to actually reach it.
    const rollNeed = (kg) => withCoreAllowance(kg) / rollYield;
    // Once a roll is going on the machine for a model number, it runs the model's
    // full minimum on top of whatever else the group asked the roll for.
    const rollTarget = (kg, extra = floorExtraKg) => rollNeed(kg + extra);
    // How many rolls make one pass of the machine, for a group that is worth
    // filling it for. Zero everywhere else, which turns the top-up off.
    // Two conditions, both required: the job makes something worth running the
    // machine full of, and the machine's width is known. The core allowance above
    // needs neither -- every roll has a core.
    //
    // Sheets fill the machine whatever the size (user, 20 Dec 2026: "if i keep
    // only one 14 inch roll at a time the remaining space goes waste ... we need to
    // maximum cover the machine 64 inch width"). The rolls added all cut the same
    // sheet size, and what the order does not need goes to the bags godown.
    const perRun = (FILL_ANY_SIZE.has(norm(batchType)) || subOrders.some((so) => isFastMovingSize(batchType, so)))
        ? rollsPerRun(batchType, groupRollWidth(batchType, attrs))
        : 0;
    const fill = (picks) => fillMachineRuns(rolls, picks, perRun, 'roll');

    // Model sheets are printed for one customer's model and are no use to anyone
    // else, so whatever is in the godown is always drawn on first and the rolls
    // only make up the shortfall. Every other type prefers to cut from a roll when
    // a roll can cover the lot.
    if (isModelSheets && required > 0) {
        // Sheets already printed with this model come first; then plain white
        // sheets of the same size, which only need printing; and a roll is cut
        // only for whatever neither of those covers. takeFrom only reads, so the
        // ladder can be run twice -- once to see how far the stock goes, again to
        // reserve just the part the job will actually consume.
        // The stock lists are arguments so a partial run can pass lists cut down to
        // the orders it keeps: sheets printed for a postponed model are no use to
        // the models that stay (see splitByStock).
        const ladder = (budget, fin = finished, alts = alternates, extra = floorExtraKg, sos = subOrders) => {
            const finTotal = fin.reduce((t, r) => t + r.avail, 0);
            const fromFinished = takeFrom(fin, Math.min(budget, finTotal), 'finished');
            let shortfall = budget - fromFinished.covered;
            // A blank answers only a model-number order: it is printed into that
            // model's sheet. The plain orders sharing the white roll -- a 17x17
            // multi-colour sheet beside a 12x17 model one -- need sheets of their
            // own size, and a 12x17 blank is no part of them. Job 157-1459 was
            // handed 1,254 plain 12x17 blanks against its 17x17 orders, after the
            // W1 and J12 sheets on the shelf had already answered every model
            // order, and went 12 kg short of roll. So the blank leg is capped at
            // what the model orders still owe once their printed sheets are drawn.
            const modelOwed = sos.filter(isModelNumberSheet)
                .reduce((t, so) => t + effectiveQty(batchType, so, rate), 0);
            const finType = new Map(fin.map((r) => [r.itemId, norm(r.type)]));
            const modelPrinted = fromFinished.picks
                .filter((p) => finType.get(p.itemId) === 'MODEL NUMBER SHEET')
                .reduce((t, p) => t + p.take, 0);
            const blankCap = Math.max(modelOwed - modelPrinted, 0);
            // A plain white sheet answers a plain order outright AND is a blank a
            // model number can be printed onto, so the same row appears in both
            // lists. Whatever the finished leg took comes off what the blank leg
            // may take, or one sheet is promised to two orders.
            const spent = new Map();
            for (const p of fromFinished.picks) spent.set(p.itemId, (spent.get(p.itemId) || 0) + p.take);
            const blanksLeft = alts
                .map((r) => ({ ...r, avail: r.avail - (spent.get(r.itemId) || 0) }))
                .filter((r) => r.avail > 1e-9);
            const blanksLeftTotal = blanksLeft.reduce((t, r) => t + r.avail, 0);
            const fromBlanks = shortfall > 0 && blankCap > 0
                ? takeFrom(blanksLeft, Math.min(shortfall, blanksLeftTotal, blankCap), 'blank')
                : { picks: [], covered: 0 };
            shortfall -= fromBlanks.covered;
            // Only the roll share carries the core allowance: a printed sheet on
            // the shelf is already the article and weighs what it weighs.
            // Once a roll goes on for a model number, it runs the floor on top of
            // what the orders owe: the plate is set up either way. A model whose
            // orders the shelf answered with sheets already printed needs no setup
            // and is not in needsRun, so it adds nothing here -- but a model
            // answered out of blanks is still going through the press, and the
            // roll is cut for its run even though the orders themselves owe the
            // machine nothing.
            const fromRolls = shortfall > 0 || extra > 0
                ? takeRolls(rolls, rollTarget(Math.max(shortfall, 0), extra), 'roll')
                : { picks: [], covered: 0 };
            const rollCover = Math.min(usableRoll(fromRolls.covered), Math.max(shortfall, 0));
            return {
                picks: [...fromFinished.picks, ...fromBlanks.picks, ...fill(fromRolls.picks)],
                covered: fromFinished.covered + fromBlanks.covered + rollCover,
                fromGodown: fromFinished.covered + fromBlanks.covered,
                fromRolls: rollCover
            };
        };
        const full = ladder(required);
        if (full.covered >= required) {
            return {
                // 1 when the godown covered it outright, 2 when only rolls were
                // used, 3 when it took a mix.
                priority: full.fromRolls === 0 ? 1 : full.fromGodown === 0 ? 2 : 3,
                picks: full.picks,
                fulfilledQty: required,
                fulfilled: subOrders,
                postponed: [],
                ...floorInfo
            };
        }
        // Which orders stay, oldest first: each is kept only if the shelf and the
        // roll still cover everything kept so far once it is added. full.covered
        // counted sheets of every model in the group, and K9 sheets are no use to
        // an M11 order -- splitting on that figure kept an order the shelf could
        // not answer and handed it another model's sheets. The stock is re-matched
        // to each trial set, so a postponed model takes its printed sheets with it
        // and a later order its own sheets do cover is still kept.
        const qtyOf = (sos) => sos.reduce((s, so) => s + effectiveQty(batchType, so), 0);
        const keptLadder = (sos) => {
            const fin = finishedBySize(stockLists.finished, sos, batchType, READY_KEY.FINISHED);
            const floor = floorFor(sos, fin);
            const res = ladder(qtyOf(sos), fin,
                finishedBySize(stockLists.alternates, sos, batchType, READY_KEY.BLANK), floor.floorExtraKg, sos);
            return { ...res, floor };
        };
        const byAge = [...subOrders].sort(
            (a, b) => num(a.Factory_Updated_Date) - num(b.Factory_Updated_Date) || a.id - b.id
        );
        let fulfilled = [];
        const postponed = [];
        let kept = null;
        for (const so of byAge) {
            const trial = [...fulfilled, so];
            const res = keptLadder(trial);
            if (res.covered >= qtyOf(trial) - 1e-6) {
                fulfilled = trial;
                kept = res;
            } else {
                postponed.push(so);
            }
        }
        if (fulfilled.length === 0) {
            return { priority: 5, picks: [], fulfilledQty: 0, fulfilled: [], postponed: subOrders };
        }
        const fulfilledQty = qtyOf(fulfilled);
        return { priority: 4, picks: kept.picks, fulfilledQty, fulfilled, postponed, ...kept.floor };
    }

    // Priority 1 — finished/semi stock covers the whole requirement.
    if (finishedTotal >= required && required > 0) {
        const { picks } = takeFrom(finished, required, 'finished');
        return { priority: 1, picks, fulfilledQty: required, fulfilled: subOrders, postponed: [] };
    }
    // Priority 2 — a raw roll (or rolls) covers the whole requirement, core
    // allowance included. Rolls that reach the requirement only on their shelf
    // weight are short by the core, and fall through to the mix or the partial
    // plan rather than promising output the floor cannot cut.
    if (rollsUsable >= required - 1e-6 && required > 0) {
        const { picks } = takeRolls(rolls, rollTarget(required), 'roll');
        return { priority: 2, picks: fill(picks), fulfilledQty: required, fulfilled: subOrders,
            postponed: [], ...floorInfo };
    }
    // Priority 3 — mix: rolls take the major share, finished covers the rest.
    if (rollsTotal > 0 && rollsUsable + finishedTotal >= required - 1e-6 && required > 0) {
        const fromRolls = takeRolls(rolls, rollTarget(required), 'roll');
        // What the rolls answer of the requirement, not of the padded target: the
        // allowance buys fabric and the floor buys a worthwhile run, but neither
        // fills an order. Their usable weight, too: the core never becomes a bag.
        const rollCover = Math.min(usableRoll(fromRolls.covered), required);
        const fromFinished = takeFrom(finished, required - rollCover, 'finished');
        return {
            priority: 3,
            picks: [...fill(fromRolls.picks), ...fromFinished.picks],
            fulfilledQty: required,
            fulfilled: subOrders,
            postponed: [],
            ...floorInfo
        };
    }
    // Priority 4 — partial: take everything available, postpone what does not fit.
    const capacity = rollsTotal + finishedTotal;
    if (capacity > 0) {
        // Ready stock counts only for orders of its own article -- see splitByStock.
        const { fulfilled, postponed } = splitByStock(batchType, subOrders, finished, rollsUsable);
        if (fulfilled.length > 0) {
            const fulfilledQty = fulfilled.reduce((s, so) => s + effectiveQty(batchType, so), 0);
            // Reserve what the sub-orders that fit will consume, not the whole
            // shelf: taking the full capacity deducted stock that later groups in
            // the same run then could not see, and left the review claiming a job
            // had drawn several times the weight it was actually planned for.
            //
            // Ready stock is drawn only for the orders that stay, re-matched to
            // them: `finished` was matched to the whole group, so it still holds
            // the bags of orders just postponed, and job 139-1269 was given 14x18
            // and 16x18 bags against a 12x18 order. Own-article stock goes first,
            // as splitByStock assumed when it said the order fits; the roll
            // carries the rest.
            const kept = finishedBySize(stockLists.finished, fulfilled, batchType, READY_KEY.FINISHED);
            const fromFinished = takeFrom(kept, fulfilledQty, 'finished');
            const fromRolls = takeRolls(rolls, rollNeed(Math.max(fulfilledQty - fromFinished.covered, 0)), 'roll');
            return {
                priority: 4,
                picks: [...fill(fromRolls.picks), ...fromFinished.picks],
                fulfilledQty,
                fulfilled,
                postponed
            };
        }
    }
    // Priority 5 — nothing usable; postpone the whole group.
    return { priority: 5, picks: [], fulfilledQty: 0, fulfilled: [], postponed: subOrders };
};

export const PRIORITY_LABEL = {
    1: 'Finished stock (full)',
    2: 'Raw roll (full)',
    3: 'Roll + finished mix',
    4: 'Partial — some postponed',
    5: 'No stock — all postponed'
};

// Orchestrate: qualify -> group -> allocate. Returns { groups, postponedCount,
// totalPlannedQty } where each group is everything the review UI and the writer
// need. `inventory` is the joined summary rows described in relevantStock.
// A model-number sub-order may name several models, each printed on one side of
// the bag: 300 pieces naming M11 and K8 need 300 M11 sheets and 300 K8 sheets, not
// 600 of either. Each model becomes its own line carrying a share of the order, so
// grouping, stock matching and the counts all work per model. The sub-order's id
// travels with every share, so the job still points back at the one order.
const splitByModel = (subOrders) => subOrders.flatMap((so) => {
    const models = parseChoiceList(so.Bag_Colour);
    if (models.length <= 1) return [so];
    return models.map((model) => ({
        ...so,
        Bag_Colour: model,
        _share: (num(so._share) || 1) / models.length
    }));
});

// Put the split lines back together once the planning maths is done. A sub-order
// naming two models is one order on the floor and one row in the totals, however
// many lines it took to work out its sheets: the shares add back to one, so the
// merged line asks for exactly what the order did.
const mergeLines = (lines) => {
    const byId = new Map();
    for (const so of lines) {
        const seen = byId.get(so.id);
        if (!seen) {
            byId.set(so.id, { ...so, _share: num(so._share) || 1 });
            continue;
        }
        seen._share += num(so._share) || 1;
        const both = [...new Set([...parseChoiceList(seen.Bag_Colour), ...parseChoiceList(so.Bag_Colour)])];
        seen.Bag_Colour = JSON.stringify(both);
    }
    return [...byId.values()];
};

// `overrides` maps a group key to the ids of physical rolls assigned to it by
// hand: { 'NW BOPP|WHITE|90|38': [412, 418] }. Everything else about the plan is
// computed the same way, so a revised plan can be reviewed exactly like a fresh one.
// Batch types that make a component of a bag rather than the bag itself. A side
// patty and a handle are only useful once the bag they belong to is being made, so
// the planner can choose to leave them until the sheets are planned.
export const COMPONENT_TYPES = new Set(['ROLLS TO SIDEPATTY', 'ROLLS TO HANDLES']);

// Pressing handles go on a bag that is already made, so a shop's pressing handle
// job waits until that shop's bags -- or the sheets they are cut from -- are
// produced. Not an option to switch off: the user, 18 Dec 2026, "only make
// pressing handle job for the shops whose sheets or bags production is done".
// `_bagDone` is set by the caller from the shop's completed jobs (BAG_JOB_TYPES).
export const WAITS_FOR_BAGS = new Set(['ROLLS TO PRESSING HANDLES']);
export const BAG_JOB_TYPES = new Set(['ROLLS TO DCUT', 'ROLLS TO UCUT', 'ROLLS TO SHEETS', 'ROLLS TO MODEL SHEETS']);

// Sub-orders the planner has set aside by hand for this run.
//
// Not a shortage, not bad data, not a decision the app is entitled to make: the
// person creating the batch knows something the document does not -- the customer
// rang, the fabric is wrong, it is going out with next week's lot -- and says so
// by taking the line out. Held apart from every other bucket so the review can say
// plainly that a person did this, and put it back on request.
export const buildPlan = ({ batchType, subOrders, itemCodes, inventory, overrides,
    excluded, sheetsFirst }) => {
    const setAside = new Set((excluded || []).map(num));
    const wanted = subOrders.filter((so) => typeNeedsSubOrder(batchType, so));
    // Waiting on the bag: a patty or a handle whose sheets are not being made yet.
    // Cutting it now only moves fabric onto a shelf to wait for the rest of the bag,
    // and it takes roll a sheet job may want first.
    const waiting = WAITS_FOR_BAGS.has(batchType)
        ? wanted.filter((so) => !so._bagDone && !setAside.has(num(so.id)))
        : sheetsFirst && COMPONENT_TYPES.has(batchType)
            ? wanted.filter((so) => !so._hasSheetsJob && !setAside.has(num(so.id)))
            : [];
    const waitingIds = new Set(waiting.map((so) => num(so.id)));
    const excludedSubOrders = wanted.filter((so) => setAside.has(num(so.id)));
    const kept = wanted.filter((so) => !setAside.has(num(so.id)) && !waitingIds.has(num(so.id)));
    // A sub-order naming two models is two lines of work, one per model. Only
    // model-number orders are split: everywhere else Bag_Colour holds actual
    // colours, and splitting those would turn one order into several.
    const eligible = kept.flatMap((so) => (isModelNumberSheet(so) ? splitByModel([so]) : [so]));

    // For roll-width batch types, resolve each sub-order's roll width first: drop
    // the ones with blank/junk geometry ('ignore'), and set aside the ones with a
    // genuine requirement no roll width can meet (null) so they can be flagged.
    const usesRollWidth = ROLL_WIDTH_TYPES.has(batchType);
    const unmatched = [];
    const missingGsm = [];   // STITCHING pieces orders with no Bag_GSM -> can't convert to kg
    const placeholderColour = [];  // colour still says MATCHING COLOUR
    const unverifiedSheet = [];    // sheet size still carries its "#" 
    const groupable = [];
    const offList = [];            // sheets no standard roll width can cut
    for (const so of eligible) {
        // A pieces-quoted order with no GSM (or a patty missing strip width / bag
        // dims / GSM) can't be sized; flag it rather than grouping a zero quantity.
        // An unresolved colour is an unfinished order, not missing stock. Caught
        // before grouping so it is never reported as postponed for want of fabric.
        if (unresolvedColour(batchType, so)) { placeholderColour.push(so); continue; }
        // A sheet size nobody has checked is not a shortage either. Caught here so
        // no roll is cut to a number that was never read by a person.
        if (unverifiedSheetSize(batchType, so)) { unverifiedSheet.push(so); continue; }
        if (cannotConvertQty(batchType, so) || cannotSizePieces(batchType, so) || cannotSizePatty(batchType, so)) { missingGsm.push(so); continue; }
        // Side/bottom patty need a roll width that is an exact multiple of the strip
        // width; flag orders no fixed roll width can satisfy.
        if (batchType === 'ROLLS TO SIDEPATTY') {
            if (pattyRollWidth(so) != null) { groupable.push(so); continue; }
            const shelf = pattyShelfRollWidth(so, inventory);
            if (shelf == null) { unmatched.push(so); continue; }
            groupable.push({ ...so, _rollWidth: shelf });
            continue;
        }
        if (batchType === 'ROLLS TO BOTTOMPATTY SHEETS') {
            if (bottomSheetDims(so) == null) { unmatched.push(so); continue; }
            groupable.push(so);
            continue;
        }
        if (!usesRollWidth) { groupable.push(so); continue; }
        const rw = requiredRollWidth(batchType, so);
        if (rw === 'ignore') continue;
        if (rw == null && SHEET_TYPES.has(batchType)) { offList.push(so); continue; }
        if (rw == null) { unmatched.push(so); continue; }
        groupable.push(so);
    }
    // Only once every standard-width sheet is placed: the off-list widths are
    // chosen across what is left: what the shelf can fulfil, then fewest jobs.
    groupable.push(...offListRollWidths(batchType, offList, inventory));

    const byKey = new Map();
    for (const so of groupable) {
        const key = groupKeyFor(batchType, so);
        if (!byKey.has(key)) byKey.set(key, { key, attrs: groupAttrs(batchType, so), subOrders: [] });
        const group = byKey.get(key);
        // A sheet job can hold plain and model-number orders together: same white
        // roll, same machine setup. Which of them arrived first must not decide how
        // the job looks for stock, so the model variant wins -- it is the wider one,
        // knowing about printed stock and about blanks to print on, and it says the
        // same things about the roll.
        if (isModelNumberSheet(so) && !group.attrs.finishedTypes) {
            group.attrs = groupAttrs(batchType, so);
        }
        group.subOrders.push(so);
    }

    // Work on a mutable copy of inventory and deduct what each group consumes, so
    // a physical roll/sheet is never allocated to two groups in the same run.
    // Largest-requirement groups are served first.
    const stock = inventory.map((r) => ({ ...r }));
    const stockById = new Map(stock.map((r) => [r.itemId, r]));

    const groups = [...byKey.values()]
        .map((g) => ({
            ...g,
            requiredQty: g.subOrders.reduce((s, so) => s + effectiveQty(batchType, so), 0),
            // What the floor has to turn out for this group, in whole items.
            requiredCount: groupOutputCount(batchType, g.subOrders)
        }))
        .sort((a, b) => b.requiredQty - a.requiredQty)
        .map((g) => {
            // Rolls named for this group by hand. Read from the working copy, so an
            // assigned roll another group has already consumed is simply gone.
            const candidates = (overrides?.[g.key] || [])
                .map((id) => stockById.get(num(id)))
                .filter((r) => r && num(r.availWeight) > 0);
            // Wrong colour is refused here too, not only hidden in the picker: an
            // assignment made before the plan was revised must not slip through on
            // a second pass.
            const manualRejected = candidates.filter((r) => !canForceRoll(r, g.attrs)).map((r) => r.itemId);
            const forced = candidates.filter((r) => canForceRoll(r, g.attrs));
            const alloc = allocateStock(g.attrs, g.subOrders, stock, batchType, undefined, forced);
            consumePicks(stockById, alloc.picks);
            // Roll-width jobs are identified by the roll they consume (one roll code
            // per group), so output codes can be resolved per model at completion.
            //
            // The roll's code, not the first code in the list. A model-sheets group
            // is offered finished stock, then blanks, then roll -- in that order --
            // so taking the first pick with a code id named a sheet already printed
            // with the customer's model. Everything downstream then believed the job
            // was cutting an "M11" roll, and asked the catalogue for an M11 sheet.
            const rollCodeId = usesRollWidth
                ? (alloc.picks.find((p) => p.source === 'roll' && p.codeId)?.codeId ?? null)
                : null;
            // Split the fulfilled requirement into what is produced from raw rolls
            // (the planned output) vs. what is pulled ready from finished godown
            // stock — finished stock is netted off the output to produce.
            const rollTaken = alloc.picks.reduce((s, p) => s + (p.source === 'roll' ? p.take : 0), 0);
            // Everything the shelf answered -- printed sheets and blanks alike.
            // Neither comes off this machine, so neither is output.
            const godownTaken = alloc.picks.reduce((s, p) => s + (p.source !== 'roll' ? p.take : 0), 0);
            // What the orders still need cut, once the shelf has answered what it
            // can. Read from the picks rather than from the requirement, or a job
            // that met half its orders off the shelf would book the whole
            // requirement as production.
            const ordersFromRoll = Math.max(alloc.fulfilledQty - godownTaken, 0);
            // What comes off the machine: the orders' share of the roll plus the
            // model-number floor, which is run whether the orders need it or not --
            // the surplus goes to the shelf for the next order of that model.
            const outputQty = Math.min(rollTaken, ordersFromRoll + num(alloc.floorExtraKg));
            const finishedQty = Math.max(alloc.fulfilledQty - Math.min(outputQty, ordersFromRoll), 0);
            const fulfilled = mergeLines(alloc.fulfilled);
            const fulfilledIds = new Set(fulfilled.map((so) => so.id));
            return {
                ...g,
                subOrders: mergeLines(g.subOrders),
                // The roll on the machine, which for patty is a multiple of the
                // strip the group is named for.
                rollWidth: groupRollWidth(batchType, g.attrs) || null,
                rollCodeId,
                matchedCodeId: usesRollWidth ? rollCodeId
                    : softMatchItemCode(g.attrs, itemCodes, batchType, outputTypeFor(batchType, g.subOrders[0])),
                ...alloc,
                fulfilled,
                // An order planned for one of its models is a planned order, so it
                // is not also listed as postponed.
                postponed: mergeLines(alloc.postponed).filter((so) => !fulfilledIds.has(so.id)),
                outputQty,
                finishedQty,
                // The plate minimum, and how much of the run it added beyond what
                // the orders need. A job cutting 1100 sheets for a 200-sheet order
                // reads as a fault unless the review says why, so both travel with
                // the group. Zero everywhere a run was cut to its orders.
                floorKg: num(alloc.floorKg),
                floorExtraKg: num(alloc.floorExtraKg),
                floorSheets: num(alloc.floorSheets),
                floorModels: num(alloc.floorModels),
                floorSurplus: Math.max(outputQty - ordersFromRoll, 0),
                // What was assigned by hand, and which of those the plan did not
                // need after all -- a roll quietly left out would otherwise look
                // like the assignment had failed.
                manualAssigned: forced.map((r) => r.itemId),
                manualUnused: forced
                    .map((r) => r.itemId)
                    .filter((id) => !alloc.picks.some((p) => p.itemId === id)),
                // Assigned but refused outright -- a wrong-colour roll. Reported so
                // the review can say why it was not used.
                manualRejected
            };
        });

    const postponedCount = groups.reduce((s, g) => s + g.postponed.length, 0);
    const totalPlannedQty = groups.reduce((s, g) => s + g.fulfilledQty, 0);
    // What the orders asked for and no stock could cover, in the same unit as the
    // planned figure. Sub-orders flagged out of every group (no roll width, or too
    // little information to size) are counted separately, not here.
    const totalPostponedQty = groups.reduce((s, g) => s + Math.max(g.requiredQty - g.fulfilledQty, 0), 0);
    const totalFinishedQty = groups.reduce((s, g) => s + g.finishedQty, 0);
    const totalOutputQty = groups.reduce((s, g) => s + g.outputQty, 0);
    const jobCount = groups.filter((g) => g.fulfilled.length > 0).length;
    // Batch-wide output requirement in items, summed from the groups.
    const totalRequiredCount = {
        count: groups.reduce((s, g) => s + g.requiredCount.count, 0),
        exact: groups.every((g) => g.requiredCount.exact),
        unknown: groups.reduce((s, g) => s + g.requiredCount.unknown, 0),
        unit: OUTPUT_COUNT_UNIT[batchType] || 'pieces'
    };

    return {
        groups, postponedCount, totalPlannedQty, totalPostponedQty, totalFinishedQty, totalOutputQty, jobCount,
        totalRequiredCount,
        unmatched: mergeLines(unmatched), unmatchedCount: mergeLines(unmatched).length,
        missingGsm: mergeLines(missingGsm), missingGsmCount: mergeLines(missingGsm).length,
        placeholderColour: mergeLines(placeholderColour),
        placeholderColourCount: mergeLines(placeholderColour).length,
        excluded: mergeLines(excludedSubOrders),
        excludedCount: mergeLines(excludedSubOrders).length,
        awaitingSheets: mergeLines(waiting),
        awaitingSheetsCount: mergeLines(waiting).length,
        // What the waiting lines are waiting for: their sheets to be planned, or
        // (pressing handles) their bags to be made.
        awaitingWhat: WAITS_FOR_BAGS.has(batchType) ? 'bags' : 'sheets',
        unverifiedSheet: mergeLines(unverifiedSheet),
        unverifiedSheetCount: mergeLines(unverifiedSheet).length
    };
};
