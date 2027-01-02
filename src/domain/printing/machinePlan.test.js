import { describe, it, expect } from 'vitest';
import { planMachines, shareInks, pressCount, movedTo, chosenPresses, singleInks, waitingGroups, coverDays, factoryDays } from './machinePlan';
import { MACHINES, singlePress } from './printingMachines';

// Pieces orders, so each one's work is plain: qty x 1.1 bags.
const so = (id, ink, fields = {}) => ({
    id, model: 'STITCHING', material: 'NON-WOVEN', plate: 'PLATE', print: 'SINGLE COLOUR',
    qty: 1000, qtyType: 'PIECES', bagW: '14', bagH: '18', sheetSize: '14x19',
    printingColour: JSON.stringify(Array.isArray(ink) ? ink : [ink]), customer: id, shop: `Shop ${id}`, ...fields
});

const machinesOf = (plan) => Object.fromEntries(plan.machines.map((m) => [m.machine, m.subOrders.map((x) => x.id)]));

describe('pressCount — the single colour presses running today (user, 22 Dec 2026)', () => {
    it('is one to three', () => {
        expect(pressCount(0)).toBe(1);
        expect(pressCount('2')).toBe(2);
        expect(pressCount(5)).toBe(3);
    });
});

describe('shareInks — an ink set stays on one press, the work is balanced', () => {
    it('gives the biggest ink first to the emptiest press', () => {
        const groups = [{ colours: 'RED', load: 300 }, { colours: 'BLACK', load: 1000 }, { colours: 'BLUE', load: 800 }];
        const { assigned, load } = shareInks(groups, ['P1', 'P2']);
        expect(Object.fromEntries(assigned)).toEqual({ BLACK: 'P1', BLUE: 'P2', RED: 'P2' });
        expect(load).toEqual({ P1: 1000, P2: 1100 });
    });

    it('counts work already moved onto a press by hand', () => {
        const { assigned } = shareInks([{ colours: 'RED', load: 100 }], ['P1', 'P2'], { P1: 500 });
        expect(assigned.get('RED')).toBe('P2');
    });
});

describe('planMachines — one batch per press', () => {
    const all = [so(1, 'BLACK'), so(2, 'BROWN'), so(3, 'RED'), so(4, 'ORANGE'), so(5, 'MAGENTA'), so(6, 'VIOLET'), so(7, 'PURPLE'), so(8, 'BLUE'), so(9, 'GREEN')];
    it('keeps the inks that run together on their own press (user, 28 Dec 2026)', () => {
        for (const singlePresses of [2, 3]) {
            expect(machinesOf(planMachines(all, { singlePresses }))).toEqual({
                [singlePress(1)]: [1, 2], [singlePress(2)]: [3, 4, 5, 7, 6], [MACHINES.DOUBLE]: [8, 9]
            });
        }
    });

    it('puts black to violet on press 1 when only one runs, blue and green still on the double', () => {
        expect(machinesOf(planMachines(all, { singlePresses: 1 }))).toEqual({
            [singlePress(1)]: [1, 2, 3, 4, 5, 7, 6], [MACHINES.DOUBLE]: [8, 9]
        });
    });

    it('gives an ink with no press of its own to the least busy single press', () => {
        const plan = planMachines([so(1, 'BLACK'), so(2, 'RED', { qty: 100 }), so(3, 'GOLD')], { singlePresses: 2 });
        expect(machinesOf(plan)).toEqual({ [singlePress(1)]: [1], [singlePress(2)]: [2, 3] });
    });

    it('sends a black order moved to a press not running back to its own press', () => {
        const plan = planMachines([so(1, 'BLACK'), so(2, 'RED', { qty: 100 })], { singlePresses: 2, overrides: { orders: { 1: singlePress(3) } } });
        expect(machinesOf(plan)).toEqual({ [singlePress(1)]: [1], [singlePress(2)]: [2] });
    });

    it('moves a shop, or one order, to the press the person chose', () => {
        const queue = [so(1, 'BLUE'), so(2, 'BLUE', { customer: 1 }), so(3, ['BLUE', 'RED'])];
        const plan = planMachines(queue, {
            singlePresses: 1,
            overrides: { shops: { 1: MACHINES.DOUBLE }, orders: { 3: singlePress(1) } }
        });
        expect(machinesOf(plan)).toEqual({ [singlePress(1)]: [3], [MACHINES.DOUBLE]: [1, 2] });
        expect(plan.machines.find((m) => m.machine === MACHINES.DOUBLE).moved).toBe(2);
    });

    it('lets an order\'s own move win over its shop\'s', () => {
        expect(movedTo({ id: 2, customer: 1 }, { shops: { 1: 'A' }, orders: { 2: 'B' } })).toBe('B');
    });

    it('shares out an order moved to a single press that is not running today', () => {
        const plan = planMachines([so(1, 'BLACK')], { singlePresses: 1, overrides: { orders: { 1: singlePress(3) } } });
        expect(machinesOf(plan)).toEqual({ [singlePress(1)]: [1] });
    });

    it('leaves plain bags out and holds orders waiting for their model run', () => {
        const plan = planMachines(
            [so(1, 'BLACK'), so(2, 'IVORY', { print: 'NO PRINT' }), so(3, 'BLACK')],
            { awaitingRun: new Set([3]) }
        );
        expect(machinesOf(plan)).toEqual({ [singlePress(1)]: [1] });
        expect(plan.held.map((h) => [h.so.id, h.state])).toEqual([[2, 'PLAIN'], [3, 'AWAITING RUN']]);
    });

    it('lists presses in floor order', () => {
        const plan = planMachines([
            so(1, 'BLACK', { material: 'PLASTIC', plate: 'STEREO', model: 'DCUT', qtyType: 'WEIGHT (KG)', qty: 10 }),
            so(2, ['RED', 'BLUE']),
            so(3, 'BLACK')
        ]);
        expect(plan.machines.map((m) => m.machine)).toEqual([singlePress(1), MACHINES.DOUBLE, MACHINES.STEREO]);
    });
});

// One button made every press's batch, so a press not printing that day had its
// orders locked into a batch all the same (user, 25 Dec 2026).
describe('chosenPresses — only the lists the person picks', () => {
    const plan = planMachines([so(1, 'BLACK'), so(2, ['RED', 'BLUE'])]);
    it('makes the ticked press and leaves the others', () => {
        expect(chosenPresses(plan, new Set([MACHINES.DOUBLE])).map((g) => g.subOrders.map((x) => x.id))).toEqual([[2]]);
    });
    it('makes nothing until a press is ticked, and ignores one with no orders today', () => {
        expect(chosenPresses(plan, new Set())).toEqual([]);
        expect(chosenPresses(plan, undefined)).toEqual([]);
        expect(chosenPresses(plan, new Set([MACHINES.STEREO]))).toEqual([]);
    });
});

describe('byProduction — the lists follow the production batches (user, 26 Dec 2026)', () => {
    const cut = so(1, 'BLACK', { productionDate: 1797638400 });
    const uncut = so(2, 'BLACK', { productionDate: null }); // Hosa Bengaluru 14805: no job on 26 Dec
    const cover = so(3, 'BLACK', { material: 'PLASTIC', model: 'DCUT', productionDate: null });
    const boxBag = so(4, 'BLACK', { model: 'BOX BAG', productionDate: null });

    it('holds a cloth order that is not cut yet, and says so', () => {
        const plan = planMachines([cut, uncut], { byProduction: true });
        expect(machinesOf(plan)).toEqual({ [singlePress(1)]: [1] });
        expect(plan.held.map((h) => [h.so.id, h.state])).toEqual([[2, 'NOT IN PRODUCTION']]);
    });

    it('lists plastic covers and dark box bags, which never have a production batch', () => {
        const plan = planMachines([cover, boxBag], { byProduction: true });
        expect(machinesOf(plan)).toEqual({ [MACHINES.PLASTIC]: [3], [MACHINES.SCREEN]: [4] });
        expect(plan.held).toEqual([]);
    });
});

describe('waitingGroups — production batches, not dates (user, 28 Dec 2026)', () => {
    const day = (d) => Date.parse(`${d}T00:00:00Z`) / 1000;
    const inBatch = (batch, d, type = 'ROLLS TO DCUT') => ({ productionBatch: batch, productionDate: day(d), productionType: type });
    const cover = { material: 'PLASTIC', model: 'DCUT' };

    it('gives each batch its printable orders, oldest batch first', () => {
        const { batches } = waitingGroups([so(1, 'RED', inBatch(179, '2026-12-24', 'ROLLS TO SHEETS')), so(2, 'RED', inBatch(171, '2026-12-19')),
            so(3, 'BLUE', inBatch(171, '2026-12-19')), so(4, 'IVORY', { ...inBatch(171, '2026-12-19'), print: 'NO PRINT' })]);
        expect(batches.map((b) => [b.id, b.day, b.type, b.orders.map((x) => x.id).sort()])).toEqual([
            [171, '2026-12-19', 'ROLLS TO DCUT', [2, 3]], [179, '2026-12-24', 'ROLLS TO SHEETS', [1]]]);
    });

    it('keeps set-aside orders apart, covers apart, and names what is not cut', () => {
        const g = waitingGroups([so(1, 'RED', { ...inBatch(171, '2026-12-19'), pendingReason: 'PLATE NOT AVAILABLE' }),
            so(2, 'RED', { ...cover, factoryDate: day('2026-12-18') }), so(3, 'RED', { ...cover, factoryDate: day('2026-12-22') }), so(4, 'RED')]);
        expect(g.pending.map((x) => x.id)).toEqual([1]);
        expect(g.batches).toEqual([]);
        expect(coverDays(g.covers).map((p) => [p.machine, p.days.map((d) => [d.day, d.orders.map((x) => x.id)])])).toEqual([
            [MACHINES.PLASTIC, [['2026-12-18', [2]], ['2026-12-22', [3]]]]]);
        expect(g.uncut.map((x) => x.id)).toEqual([4]);
    });

    it('shows the factory dates with most orders, in date order', () => {
        const at = (d) => ({ factoryDate: day(d) });
        const orders = [at('2026-12-23'), at('2026-12-23'), at('2026-12-21'), at('2026-12-21'), at('2026-12-17')];
        expect(factoryDays(orders, 2)).toEqual({ days: [{ day: '2026-12-21', orders: 2 }, { day: '2026-12-23', orders: 2 }], others: 1 });
    });
});

describe('a machine for a whole ink (user, 28 Dec 2026)', () => {
    const queue = [so(1, 'BLACK'), so(2, 'BLUE'), so(3, 'GREEN'), so(4, ['BLUE', 'RED']), so(5, 'BLUE', { material: 'PLASTIC', model: 'DCUT' })];

    it('moves blue to a single colour press for the day, and nothing else', () => {
        const plan = planMachines(queue, { singlePresses: 1, overrides: { inks: { BLUE: singlePress(1) } } });
        const got = machinesOf(plan);
        expect(got[singlePress(1)]).toEqual([1, 2]);
        expect([...got[MACHINES.DOUBLE]].sort()).toEqual([3, 4]);
        expect(got[MACHINES.PLASTIC]).toEqual([5]);
    });

    it('lets a shop or order move win over its ink', () => {
        expect(movedTo(queue[1], { inks: { BLUE: MACHINES.DOUBLE }, orders: { 2: singlePress(1) } })).toBe(singlePress(1));
    });

    it('offers the single colour inks in printing sequence, with where each goes', () => {
        expect(singleInks(planMachines([...queue].reverse(), { singlePresses: 1, overrides: { inks: { BLUE: singlePress(1) } } }))).toEqual([
            { ink: 'BLACK', orders: 1, machines: [singlePress(1)] }, { ink: 'BLUE', orders: 1, machines: [singlePress(1)] }, { ink: 'GREEN', orders: 1, machines: [MACHINES.DOUBLE] }
        ]);
    });
});
