import { describe, it, expect } from 'vitest';
import { allocateStock, groupAttrs, effectiveQty, PRIORITY_LABEL, buildPlan } from './productionBatch';

// A side-patty group: every sub-order in it is cuttable from the same roll width,
// and the strips differ only in length. This is the shape job 25-216 had.
const BT = 'ROLLS TO SIDEPATTY';
const so = (id, bagW, bagH, qty) => ({
    id, Model: 'STITCHING', Material: 'NON-WOVEN', Print: 'SINGLE COLOUR',
    Quantity: qty, Quantity_Type: 'PIECES',
    Bag_Width: String(bagW), Bag_Height: String(bagH), Bag_GSM: '75',
    Bag_Colour: '["RED"]', Roll_Material: 'NW REGULAR',
    Sidepatty_Width: '6', Sidepatty_Colour: 'RED', Sidepatty_GSM: '75'
});

// An inventory row as the joined stock summary hands it over.
const stock = (over) => ({
    itemId: 'X', codeId: 1, material: 'NW REGULAR', colour: 'RED', gsm: '75',
    width: null, height: null, availWeight: 0, type: 'SIDEPATTY', ...over
});
// A side-patty group cuts 6" strips two across a 12" roll, so the group asks for
// a roll of exactly that width -- see groupAttrs.rollWidth. A 36" roll is not an
// alternative it will take.
const rollRow = (itemId, kg, width = '12') =>
    stock({ itemId, type: 'ROLL', gsm: '75', width, height: null, availWeight: kg });
const pattyRow = (itemId, h, kg) =>
    stock({ itemId, type: 'SIDEPATTY', width: '6', height: String(h), availWeight: kg });

const attrsFor = (s) => groupAttrs(BT, s);
const allocate = (subs, inventory, rate = 0.1) =>
    allocateStock(attrsFor(subs[0]), subs, inventory, BT, undefined, undefined, rate);
const need = (subs, rate = 0.1) => subs.reduce((t, s) => t + effectiveQty(BT, s, rate), 0);
const took = (res, itemId) =>
    res.picks.filter((p) => p.itemId === itemId).reduce((t, p) => t + p.take, 0);

describe('allocateStock — which stock a job is given', () => {
    it('answers the whole order from the shelf when the shelf can (priority 1)', () => {
        const subs = [so(1, 16, 18, 300)];
        const res = allocate(subs, [pattyRow('P54', 54, 100)]);
        expect(res.priority).toBe(1);
        expect(res.picks.every((p) => p.source === 'finished')).toBe(true);
        expect(res.postponed).toEqual([]);
        expect(res.fulfilledQty).toBeCloseTo(need(subs), 6);
    });

    it('cuts from a roll when a roll can cover the lot (priority 2)', () => {
        const subs = [so(1, 16, 18, 300)];
        const res = allocate(subs, [rollRow('R1', 500)]);
        expect(res.priority).toBe(2);
        expect(res.picks.every((p) => p.source === 'roll')).toBe(true);
    });

    it('mixes roll and shelf when neither covers it alone (priority 3)', () => {
        const subs = [so(1, 16, 18, 1000)];
        const want = need(subs);
        // Neither leg covers it alone; together they do.
        const res = allocate(subs, [rollRow('R1', want * 0.6), pattyRow('P54', 54, want * 0.6)]);
        expect(res.priority).toBe(3);
        expect(new Set(res.picks.map((p) => p.source))).toEqual(new Set(['roll', 'finished']));
        expect(res.postponed).toEqual([]);
    });

    it('postpones what will not fit rather than half-answering an order (priority 4)', () => {
        // A sub-order is fulfilled whole or not at all.
        const subs = [so(1, 16, 18, 300), so(2, 16, 18, 300), so(3, 16, 18, 300)];
        const res = allocate(subs, [pattyRow('P54', 54, effectiveQty(BT, subs[0], 0.1) * 1.2)]);
        expect(res.priority).toBe(4);
        expect(res.fulfilled.length + res.postponed.length).toBe(3);
        expect(res.postponed.length).toBeGreaterThan(0);
    });

    it('postpones everything when there is nothing to give (priority 5)', () => {
        const res = allocate([so(1, 16, 18, 300)], []);
        expect(res.priority).toBe(5);
        expect(res.picks).toEqual([]);
        expect(res.postponed).toHaveLength(1);
        expect(PRIORITY_LABEL[res.priority]).toMatch(/postponed/i);
    });
});

describe('allocateStock — ready stock may only answer what it fits', () => {
    it('will not let a 6x46 strip answer a bag that needs 6x54', () => {
        // A strip cut for one bag is eight inches short for another. One batch drew
        // 175 bundles that way and left the orders it was meant to answer unanswered
        // while looking satisfied.
        const subs = [so(1, 16, 18, 300)];                 // wants 6x54
        const res = allocate(subs, [pattyRow('P46', 46, 1000)]);
        expect(took(res, 'P46')).toBe(0);
        expect(res.priority).toBe(5);
    });

    it('caps each size at its own orders, not at the job\'s whole requirement', () => {
        // The 25-216 shape: plenty of one length on the shelf, an order that barely
        // wants it, and a different length that is short.
        const subs = [so(1, 12, 16, 300), so(2, 16, 18, 1100)];   // 6x46 and 6x54
        const res = allocate(subs, [pattyRow('P46', 46, 500), pattyRow('P54', 54, 5)]);
        const want46 = effectiveQty(BT, subs[0], 0.1);
        expect(took(res, 'P46')).toBeLessThanOrEqual(want46 + 1e-9);
        expect(took(res, 'P46')).toBeGreaterThan(0);
    });

    it('drops a size nobody ordered entirely', () => {
        const subs = [so(1, 16, 18, 300)];
        const res = allocate(subs, [pattyRow('P54', 54, 100), pattyRow('P40', 40, 100)]);
        expect(took(res, 'P40')).toBe(0);
    });
});

describe('allocateStock — the roll pools', () => {
    it('never gives a job less than it asked for when stock is there', () => {
        const subs = [so(1, 16, 18, 500)];
        const want = need(subs);
        const res = allocate(subs, [rollRow('R1', want * 10)]);
        const taken = res.picks.reduce((t, p) => t + p.take, 0);
        expect(taken).toBeGreaterThanOrEqual(want - 1e-9);
    });

    it('reserves only what the sub-orders that fit will consume', () => {
        // Taking the whole shelf deducted stock later groups in the same run could
        // not then see, and left the review claiming a job had drawn several times
        // the weight it was planned for.
        const subs = [so(1, 16, 18, 100)];
        const res = allocate(subs, [pattyRow('P54', 54, 10_000)]);
        const taken = res.picks.reduce((t, p) => t + p.take, 0);
        expect(taken).toBeLessThan(1000);
    });

    it('gives every pick an item to draw against and a positive amount', () => {
        const subs = [so(1, 16, 18, 1000)];
        const want = need(subs);
        const res = allocate(subs, [rollRow('R1', want * 0.5), pattyRow('P54', 54, want)]);
        for (const p of res.picks) {
            expect(p.itemId).toBeTruthy();
            expect(p.take).toBeGreaterThan(0);
            expect(['roll', 'finished', 'blank']).toContain(p.source);
        }
    });
});

describe('allocateStock — a model number is answered by its own model', () => {
    const ST = 'ROLLS TO SHEETS';
    const modelSo = (id, model, qty) => ({
        id, Model: 'STITCHING', Material: 'NON-WOVEN', Print: 'MODEL NUMBER',
        Quantity: qty, Quantity_Type: 'PIECES', Sheet_Size: '16x19',
        Bag_Width: '16', Bag_Height: '18', Bag_GSM: '110',
        Bag_Colour: `["${model}"]`, Roll_Material: 'NW VIRGIN'
    });
    const sheetRow = (itemId, colour, kg, type = 'MODEL NUMBER SHEET') => stock({
        itemId, type, material: 'NW VIRGIN', colour, gsm: '110',
        width: '16', height: '19', availWeight: kg
    });

    it('will not answer an M11 order out of a stack of K9 sheets', () => {
        const subs = [modelSo(1, 'M11', 500)];
        const res = allocateStock(groupAttrs(ST, subs[0]), subs,
            [sheetRow('K9', 'K9', 500)], ST, undefined, undefined, 0.1);
        expect(took(res, 'K9')).toBe(0);
    });

    it('answers it out of its own model', () => {
        const subs = [modelSo(1, 'M11', 500)];
        const res = allocateStock(groupAttrs(ST, subs[0]), subs,
            [sheetRow('M11', 'M11', 500)], ST, undefined, undefined, 0.1);
        expect(took(res, 'M11')).toBeGreaterThan(0);
    });

    it('treats a plain white sheet as a blank to be printed, not as finished stock', () => {
        // Counting it as finished told the planner the order was already answered,
        // so no plate and no press run were set up for it.
        const subs = [modelSo(1, 'M11', 500)];
        const res = allocateStock(groupAttrs(ST, subs[0]), subs,
            [sheetRow('W', 'WHITE', 500, 'SHEET')], ST, undefined, undefined, 0.1);
        const blank = res.picks.filter((p) => p.itemId === 'W');
        expect(blank.every((p) => p.source === 'blank')).toBe(true);
    });
});

// Batch 2026-10-27 - ROLLS TO DCUT - 90. The bags godown held 55.7 kg of red 80
// GSM 16x20 D-cut bags, ivory 16x20, white 14x20 and more -- the exact bags its
// orders asked for -- and not one job was offered any of it. A D-cut group is
// keyed by the ROLL it cuts (45"), and the ready-stock search inherited that width
// from the group, so it looked for 45"-wide bags. No D-cut batch had ever been
// given ready stock. The floor reported "no size of D-cut or handle came out".
describe('allocateStock — a D-cut batch draws ready bags by bag size, not roll width', () => {
    const DC = 'ROLLS TO DCUT';
    const bagOrder = (id, model, w, h, kg, colour = 'RED') => ({
        id, Model: model, Material: 'NON-WOVEN', Print: 'SINGLE COLOUR',
        Quantity: kg, Quantity_Type: 'WEIGHT (KG)',
        Bag_Width: String(w), Bag_Height: String(h), Bag_GSM: '80',
        Bag_Colour: `["${colour}"]`, Roll_Material: 'NW REGULAR'
    });
    const bags = (itemId, type, w, h, kg, colour = 'RED') =>
        stock({ itemId, type, colour, gsm: '80', width: String(w), height: String(h), availWeight: kg });
    const dcRoll = (itemId, kg, width) =>
        stock({ itemId, type: 'ROLL', gsm: '80', width: String(width), availWeight: kg });
    const plan = (subs, inventory) =>
        allocateStock(groupAttrs(DC, subs[0]), subs, inventory, DC, undefined, undefined, 0.1);
    const rollFor = (s) => groupAttrs(DC, s).width;

    it('answers a D-cut order from ready D-cut bags of its size (sub-order 13074)', () => {
        const subs = [bagOrder(13074, 'DCUT', 16, 20, 20)];
        const res = plan(subs, [bags('DC-RED-16x20', 'DCUT BAG', 16, 20, 55.7)]);
        expect(took(res, 'DC-RED-16x20')).toBeCloseTo(effectiveQty(DC, subs[0], 0.1), 6);
        expect(res.priority).toBe(1);
    });

    it('does not hand a D-cut order bags of another size', () => {
        const subs = [bagOrder(13074, 'DCUT', 16, 20, 20)];
        const res = plan(subs, [
            bags('DC-RED-14x18', 'DCUT BAG', 14, 18, 39.76),
            dcRoll('R', 200, rollFor(subs[0]))
        ]);
        expect(took(res, 'DC-RED-14x18')).toBe(0);
        expect(took(res, 'R')).toBeGreaterThan(0);
    });

    // Job 817's shape. Its real handle-bag shelf held 10.6 kg against 11 kg owed
    // with the overage, which a whole-or-nothing order cannot take; given enough,
    // each model draws its own kind of bag.
    it('serves a job holding both models from both kinds of ready bag (job 817)', () => {
        const subs = [bagOrder(13199, 'DCUT', 14, 18, 10), bagOrder(13200, 'HANDLE', 16, 20, 10)];
        const res = plan(subs, [
            bags('DC-RED-14x18', 'DCUT BAG', 14, 18, 39.76),
            bags('HB-RED-16x20', 'HANDLE BAG', 16, 20, 20)
        ]);
        expect(took(res, 'DC-RED-14x18')).toBeCloseTo(effectiveQty(DC, subs[0], 0.1), 6);
        expect(took(res, 'HB-RED-16x20')).toBeCloseTo(effectiveQty(DC, subs[1], 0.1), 6);
    });

    it('does not give a handle-model order D-cut bags of the same size', () => {
        const subs = [bagOrder(13200, 'HANDLE', 16, 20, 10)];
        const res = plan(subs, [bags('DC-RED-16x20', 'DCUT BAG', 16, 20, 55.7)]);
        expect(took(res, 'DC-RED-16x20')).toBe(0);
    });

    it('does not give ready bags of another colour', () => {
        const subs = [bagOrder(13074, 'DCUT', 16, 20, 20)];
        const res = plan(subs, [bags('DC-IVORY-16x20', 'DCUT BAG', 16, 20, 49.78, 'IVORY')]);
        expect(took(res, 'DC-IVORY-16x20')).toBe(0);
    });
});

// Batch 139 (30 Nov 2026). The white 80 GSM 42" group held 12x18, 16x20, 14x18 and
// 16x18 orders, with 15.4 kg of roll and ready bags of the last three sizes. The
// shelf was counted as one heap, so the 12x18 order "fitted"; the 14x18 and 16x18
// orders were postponed, and their bags were then handed to the 12x18 order --
// job 139-1269, which reached the floor 18 kg short of roll. The other two jobs
// in the batch with the same fault (1266, 1270) had no roll at all.
describe('allocateStock — a partial job keeps only ready stock its own orders can use', () => {
    const DC = 'ROLLS TO DCUT';
    const bagOrder = (id, model, w, h, kg, day) => ({
        id, Model: model, Material: 'NON-WOVEN', Print: 'SINGLE COLOUR',
        Quantity: kg, Quantity_Type: 'WEIGHT (KG)', Factory_Updated_Date: day,
        Bag_Width: String(w), Bag_Height: String(h), Bag_GSM: '80',
        Bag_Colour: '["WHITE"]', Roll_Material: 'NW REGULAR'
    });
    const bags = (itemId, type, w, h, kg) =>
        stock({ itemId, type, colour: 'WHITE', gsm: '80', width: String(w), height: String(h), availWeight: kg });
    const roll = (itemId, kg) => stock({ itemId, type: 'ROLL', colour: 'WHITE', gsm: '80', width: '42', availWeight: kg });
    const plan = (subs, inventory) =>
        allocateStock(groupAttrs(DC, subs[0]), subs, inventory, DC, undefined, undefined, 0.1);
    const sizeOfItem = { 'HB-16x20': 'HANDLE|16x20', 'DC-14x18': 'DCUT|14x18', 'DC-16x18': 'DCUT|16x18', 'DC-12x18': 'DCUT|12x18' };
    const articleOf = (so) => `${so.Model}|${so.Bag_Width}x${so.Bag_Height}`;
    const subs = [
        bagOrder(13971, 'DCUT', 12, 18, 30, 1),
        bagOrder(14041, 'HANDLE', 16, 20, 10, 2),
        bagOrder(14043, 'DCUT', 14, 18, 10, 3),
        bagOrder(14178, 'DCUT', 16, 18, 10, 4)
    ];
    const shelf = [
        roll('SRB-22', 15.4),
        bags('HB-16x20', 'HANDLE BAG', 16, 20, 16.14),
        bags('DC-14x18', 'DCUT BAG', 14, 18, 12.06),
        bags('DC-16x18', 'DCUT BAG', 16, 18, 3.1)
    ];

    it('never hands a kept order the ready bags of a postponed one', () => {
        const res = plan(subs, shelf);
        const kept = new Set(res.fulfilled.map(articleOf));
        for (const p of res.picks.filter((x) => x.source === 'finished')) {
            expect(kept.has(sizeOfItem[p.itemId])).toBe(true);
        }
    });

    it('postpones the order the roll cannot carry, instead of counting other sizes towards it', () => {
        const res = plan(subs, shelf);
        // 33 kg of 12x18 with no 12x18 on the shelf and 15.4 kg of roll: it waits.
        expect(res.postponed.map((s) => s.id)).toContain(13971);
        expect(res.fulfilled.map((s) => s.id)).toEqual(expect.arrayContaining([14041, 14043, 14178]));
    });

    it('covers every kept order: its own ready stock first, the roll for the rest', () => {
        const res = plan(subs, shelf);
        let rollLeft = res.picks.filter((p) => p.source === 'roll').reduce((t, p) => t + p.whole, 0);
        for (const so of res.fulfilled) {
            const own = res.picks.filter((p) => p.source === 'finished' && sizeOfItem[p.itemId] === articleOf(so))
                .reduce((t, p) => t + p.take, 0);
            rollLeft -= Math.max(effectiveQty(DC, so) - own, 0);
        }
        expect(rollLeft).toBeGreaterThanOrEqual(-1e-6);
    });

    it('still keeps the old order when it is the one the roll can carry', () => {
        const res = plan(subs, [...shelf.slice(1), roll('SRB-BIG', 40)]);
        expect(res.fulfilled.map((s) => s.id)).toContain(13971);
        const kept = new Set(res.fulfilled.map(articleOf));
        for (const p of res.picks.filter((x) => x.source === 'finished')) {
            expect(kept.has(sizeOfItem[p.itemId])).toBe(true);
        }
    });
});

// The model-number side of the same fault. A sheet group can hold several models;
// printed sheets answer only their own model. Deciding which orders fit on the
// shelf's pooled weight kept an older K9 order on the strength of M11 sheets and
// then handed it those sheets -- and a K9 order postponed still charged its
// minimum press run to the job, leaving a roll on a job that printed nothing.
describe('allocateStock — a partial model-sheet job keeps only its own models\' sheets', () => {
    const ST = 'ROLLS TO SHEETS';
    const modelSo = (id, model, qty, day) => ({
        id, Model: 'STITCHING', Material: 'NON-WOVEN', Print: 'MODEL NUMBER',
        Quantity: qty, Quantity_Type: 'PIECES', Sheet_Size: '16x19',
        Bag_Width: '16', Bag_Height: '18', Bag_GSM: '110',
        Bag_Colour: `["${model}"]`, Roll_Material: 'NW VIRGIN', Factory_Updated_Date: day
    });
    const sheetRow = (itemId, colour, kg, type = 'MODEL NUMBER SHEET') => stock({
        itemId, type, material: 'NW VIRGIN', colour, gsm: '110',
        width: '16', height: '19', availWeight: kg
    });
    const roll16 = (itemId, kg) => stock({ itemId, type: 'ROLL', material: 'NW VIRGIN', colour: 'WHITE', gsm: '110', width: '16', availWeight: kg });
    // K9 is the older order; the shelf holds plenty of M11 and nothing for K9.
    const subs = [modelSo(1, 'K9', 500, 1), modelSo(2, 'M11', 500, 2)];
    const plan = (inventory) => allocateStock(groupAttrs(ST, subs[0]), subs, inventory, ST, undefined, undefined, 0.1);
    const modelOf = { M11: 'M11', K9: 'K9' };
    const keptModels = (res) => new Set(res.fulfilled.map((so) => JSON.parse(so.Bag_Colour)[0]));

    it('does not hand the older K9 order the M11 sheets', () => {
        const res = plan([sheetRow('M11', 'M11', 60)]);
        expect(res.fulfilled.map((s) => s.id)).not.toContain(1);
        const kept = keptModels(res);
        for (const p of res.picks.filter((x) => x.source === 'finished')) {
            expect(kept.has(modelOf[p.itemId])).toBe(true);
        }
    });

    it('still keeps the later M11 order its own sheets answer', () => {
        const res = plan([sheetRow('M11', 'M11', 60)]);
        expect(res.fulfilled.map((s) => s.id)).toEqual([2]);
        expect(took(res, 'M11')).toBeCloseTo(effectiveQty(ST, subs[1], 0.1), 6);
    });

    it('does not leave a roll on the job for the minimum run of a postponed model', () => {
        // 10 kg of K9 is printed, so K9's open demand falls under its minimum run
        // and the group as a whole would add a floor -- but K9 is not being run.
        const res = plan([sheetRow('K9', 'K9', 10), sheetRow('M11', 'M11', 60), roll16('R16', 10)]);
        expect(res.fulfilled.map((s) => s.id)).toEqual([2]);
        expect(res.picks.filter((p) => p.source === 'roll')).toEqual([]);
        expect(res.floorExtraKg).toBe(0);
    });

    it('keeps both when plain white blanks cover the K9 order', () => {
        const res = plan([sheetRow('M11', 'M11', 60), sheetRow('W', 'WHITE', 30, 'SHEET')]);
        expect(res.fulfilled.map((s) => s.id).sort()).toEqual([1, 2]);
        expect(res.picks.filter((p) => p.itemId === 'W').every((p) => p.source === 'blank')).toBe(true);
    });
});

describe('allocateStock — short rolls still carry the core allowance', () => {
    // Job 149-1374: seven 10x14 white D-cut orders (110 kg, 121 with the 10%), 21.25
    // kg of ready 10x14 bags, and only three 32" rolls -- 100.3 kg. Planned on the
    // rolls' shelf weight, the job was asked for 99.75 kg of bags from 100.3 kg of
    // roll, when the core allowance says it needed about 104.7.
    const DC = 'ROLLS TO DCUT';
    const order = (id, kg, day) => ({
        id, Model: 'DCUT', Material: 'NON-WOVEN', Print: 'SINGLE COLOUR',
        Quantity: kg, Quantity_Type: 'WEIGHT (KG)', Factory_Updated_Date: day,
        Bag_Width: '10', Bag_Height: '14', Bag_GSM: '80',
        Bag_Colour: '["WHITE"]', Roll_Material: 'NW REGULAR'
    });
    const roll = (itemId, kg) => stock({ itemId, type: 'ROLL', colour: 'WHITE', gsm: '80', width: '32', availWeight: kg });
    const ready = stock({ itemId: 'DC-10x14', type: 'DCUT BAG', colour: 'WHITE', gsm: '80', width: '10', height: '14', availWeight: 21.25 });
    const subs = [
        order(14172, 10, 1), order(14220, 20, 1), order(14258, 20, 1), order(14259, 10, 1),
        order(14265, 30, 1), order(14280, 10, 1), order(14276, 10, 5)
    ];
    const rolls = [roll('SRB-48', 34.1), roll('SRB-49', 33.2), roll('SRB-50', 33)];
    const plan = (inventory) =>
        allocateStock(groupAttrs(DC, subs[0]), subs, inventory, DC, undefined, undefined, 0.1);

    it('postpones the newest order instead of planning past the core', () => {
        const res = plan([...rolls, ready]);
        expect(res.priority).toBe(4);
        expect(res.postponed.map((s) => s.id)).toEqual([14276]);
    });

    it('leaves every kept order cuttable once the core is taken off the roll', () => {
        const res = plan([...rolls, ready]);
        const fromShelf = res.picks.filter((p) => p.source === 'finished').reduce((t, p) => t + p.take, 0);
        const rollShelf = res.picks.filter((p) => p.source === 'roll').reduce((t, p) => t + p.whole, 0);
        const toCut = res.fulfilledQty - fromShelf;
        expect(toCut * 1.05).toBeLessThanOrEqual(rollShelf + 1e-6);
    });

    it('still plans the whole group when the rolls cover it with the core to spare', () => {
        const res = plan([...rolls, roll('SRB-51', 30), ready]);
        expect(res.postponed).toEqual([]);
    });
});

describe('allocateStock — plain blanks answer only model-number orders', () => {
    // Job 157-1459: 12x17 model sheets (W1, J12) and 17x17 multi-colour sheets on
    // one white 17" roll. The W1 sheets on the shelf answered the model order; the
    // plain 12x17 blanks were then counted against the 17x17 orders, which they
    // cannot answer, and the job got 12 kg less roll than it needed.
    const ST = 'ROLLS TO SHEETS';
    const sheetSo = (id, print, colour, size, qty) => ({
        id, Model: 'STITCHING', Material: 'NON-WOVEN', Print: print,
        Quantity: qty, Quantity_Type: 'PIECES', Sheet_Size: size,
        Bag_Width: '12', Bag_Height: '16', Bag_GSM: '110',
        Bag_Colour: `["${colour}"]`, Roll_Material: 'NW VIRGIN', Factory_Updated_Date: id
    });
    const sheetRow = (itemId, colour, w, h, kg, type) => stock({
        itemId, type, material: 'NW VIRGIN', colour, gsm: '110', width: String(w), height: String(h), availWeight: kg
    });
    const roll17 = (itemId, kg) => stock({ itemId, type: 'ROLL', material: 'NW VIRGIN', colour: 'WHITE', gsm: '110', width: '17', availWeight: kg });
    const subs = [sheetSo(1, 'MODEL NUMBER', 'W1', '12x17', 500), sheetSo(2, 'MULTI COLOUR', 'WHITE', '17x17', 2600)];
    const attrs = groupAttrs(ST, subs[0]);
    const plan = (inventory) => allocateStock(attrs, subs, inventory, ST, undefined, undefined, 0.1);
    const printedW1 = sheetRow('W1', 'W1', 12, 17, 30, 'MODEL NUMBER SHEET');
    const blanks = sheetRow('B12', 'WHITE', 12, 17, 18.2, 'SHEET');
    const rolls = [roll17('R1', 20.6), roll17('R2', 33.7), roll17('R3', 33.3), roll17('R4', 33.4), roll17('R5', 33.5)];

    it('takes no blanks once the printed sheets answer every model order', () => {
        const res = plan([printedW1, blanks, ...rolls]);
        expect(res.postponed).toEqual([]);
        expect(res.picks.filter((p) => p.source === 'blank')).toEqual([]);
    });

    it('gives the plain orders enough roll for their own sheets, core included', () => {
        const res = plan([printedW1, blanks, ...rolls]);
        const plainNeed = effectiveQty(ST, subs[1], 0.1);
        const rollShelf = res.picks.filter((p) => p.source === 'roll').reduce((t, p) => t + p.whole, 0);
        expect(rollShelf).toBeGreaterThanOrEqual(plainNeed * 1.05 - 1e-6);
    });

    it('still prints a model order onto blanks when no printed sheets are there', () => {
        const res = plan([blanks, ...rolls]);
        const blankKg = res.picks.filter((p) => p.source === 'blank').reduce((t, p) => t + p.take, 0);
        expect(blankKg).toBeGreaterThan(0);
        expect(blankKg).toBeLessThanOrEqual(effectiveQty(ST, subs[0], 0.1) + 1e-6);
    });
});

describe('sheets fill the 64" machine for any size', () => {
    const ST = 'ROLLS TO SHEETS';
    const sheetSo = {
        id: 1, Model: 'STITCHING', Material: 'NON-WOVEN', Print: 'SINGLE COLOUR',
        Quantity: 200, Quantity_Type: 'PIECES', Sheet_Size: '14x21',
        Bag_Width: '14', Bag_Height: '20', Bag_GSM: '110',
        Bag_Colour: '["RELIANCE GREEN"]', Roll_Material: 'NW REGULAR'
    };
    const roll = (itemId, kg) => stock({
        itemId, type: 'ROLL', material: 'NW REGULAR', colour: 'RELIANCE GREEN', gsm: '110',
        width: '14', height: null, availWeight: kg
    });
    const rollsOf = (inventory) => {
        const plan = buildPlan({ batchType: ST, subOrders: [{ ...sheetSo }], itemCodes: [], inventory, overrides: {}, excluded: [] });
        return plan.groups.flatMap((g) => g.picks || []).filter((p) => p.source === 'roll');
    };

    it('gives a 14x21 job four 14" rolls, not the one the order needs', () => {
        const rolls = rollsOf([roll('A', 15.5), roll('B', 31.6), roll('C', 17.28), roll('D', 20), roll('E', 25)]);
        expect(rolls.length).toBe(4);
        expect(rolls.filter((p) => p.fillsRun).length).toBe(3);
    });

    it('runs as it is when the shelf has no more rolls of that kind', () => {
        expect(rollsOf([roll('A', 15.5)]).length).toBe(1);
    });
});
