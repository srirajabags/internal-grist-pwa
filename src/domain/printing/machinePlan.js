// The day's printing laid out the way the batches will be made: one batch per
// press, a job per ink set on it, an output per shop.
//
//   - every order goes to the press its kind suggests (printingMachines.js),
//     unless the person making the batches moved it there by hand, or moved its
//     whole shop (user, 22 Dec 2026: "give option to select machine or add that
//     particular shops to particular machine"), or sent a whole single colour
//     ink to another press for the day (user, 28 Dec 2026: blue and green are
//     sometimes printed on the two colour machine)
//   - single colour work is shared between however many of the three
//     single-colour presses are running that day, which the person says
//     (user, 22 Dec 2026), and it is shared by ink: an ink set never splits
//     across two presses, since each press is dressed once per ink
//   - plain bags are left out (user, 22 Dec 2026)
//
// Sharing by ink: the biggest ink set first, each to the press with the least
// work so far -- so one heavy colour does not leave a press idle. Work is
// counted in bags (printLoad), every bag being one impression. A per-shift
// minimum per press is still to come from the user.

import {
    MACHINES, MACHINE_LIST, SINGLE_PRESSES, singlePress, machineKind, suggestedMachine,
    printingState, colourKey, AWAITING_RUN, byColour, needsProduction, NOT_IN_PRODUCTION
} from './printingMachines.js';
import { batchPlan } from './printingJobs.js';
import { printLoad, rowOrder } from './printingSheet.js';

const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);

// How many single-colour presses can run: at least one, at most three.
export const pressCount = (n) => Math.min(SINGLE_PRESSES, Math.max(1, Math.floor(num(n)) || 1));

// The press an order was sent to by hand, if it was: its own move first, then
// its shop's, then its ink's. Each may name a single-colour press outright (SINGLE COLOUR
// OFFSET 2) or just the kind, to be shared out with the rest.
export const movedTo = (so, overrides = {}) =>
    overrides.orders?.[so.id] || (so.customer ? overrides.shops?.[so.customer] : null)
    || (suggestedMachine(so) === MACHINES.SINGLE ? overrides.inks?.[colourKey(so)] : null) || null;

// The single colour inks in the orders, in printing sequence, with where each is
// going -- what the person picks a press for.
export const singleInks = (plan) => {
    const inks = new Map();
    for (const { machine, subOrders } of plan?.machines || []) {
        for (const so of subOrders) {
            if (suggestedMachine(so) !== MACHINES.SINGLE) continue;
            const ink = colourKey(so);
            if (!inks.has(ink)) inks.set(ink, { ink, orders: 0, machines: new Set() });
            inks.get(ink).orders += 1;
            inks.get(ink).machines.add(machine);
        }
    }
    return [...inks.values()].map((x) => ({ ...x, machines: [...x.machines] })).sort((a, b) => byColour(a.ink, b.ink));
};

// Ink sets to presses, biggest first, each to the least-loaded press; a tie
// goes to the lower-numbered press. `start` is the work already on each press
// from orders moved there by hand.
export const shareInks = (groups, presses, start = {}) => {
    const load = new Map(presses.map((p) => [p, num(start[p])]));
    const assigned = new Map();
    const order = [...groups].sort((a, b) => b.load - a.load || a.colours.localeCompare(b.colours));
    for (const g of order) {
        let best = presses[0];
        for (const p of presses) if (load.get(p) < load.get(best)) best = p;
        assigned.set(g.colours, best);
        load.set(best, load.get(best) + g.load);
    }
    return { assigned, load: Object.fromEntries(load) };
};

// The plan: presses in floor order, each with its orders, its jobs (one per ink
// set) and the load it carries; and the orders held back, with why.
//
// opts = { singlePresses, overrides: { orders: {soId: machine}, shops: {customerId: machine}, inks: {colourKey: machine} },
//          awaitingRun: Set(soId), perKg, byProduction }
//
// byProduction: the orders were read with their production batch, so a cloth
// order without one is held as not cut yet.
export const planMachines = (subOrders, opts = {}) => {
    const presses = Array.from({ length: pressCount(opts.singlePresses) }, (_, i) => singlePress(i + 1));
    const load = (so) => printLoad(so, opts.perKg);
    const held = [];
    const byMachine = new Map();
    const pool = [];
    const put = (machine, so) => {
        if (!byMachine.has(machine)) byMachine.set(machine, []);
        byMachine.get(machine).push(so);
    };

    for (const so of subOrders || []) {
        const state = printingState(so);
        if (state !== 'PRINT') { held.push({ so, state }); continue; }
        if (opts.awaitingRun?.has?.(Number(so.id))) { held.push({ so, state: AWAITING_RUN }); continue; }
        if (opts.byProduction && needsProduction(so) && !so.productionDate) { held.push({ so, state: NOT_IN_PRODUCTION }); continue; }
        const target = movedTo(so, opts.overrides) || suggestedMachine(so);
        // A move to a press that is not running today joins the shared pool.
        if (target === MACHINES.SINGLE || (machineKind(target) === MACHINES.SINGLE && !presses.includes(target))) pool.push(so);
        else put(target, so);
    }

    // The single-colour pool, shared by ink.
    const inks = new Map();
    for (const so of pool) {
        const key = colourKey(so);
        if (!inks.has(key)) inks.set(key, { colours: key, subOrders: [], load: 0 });
        const g = inks.get(key);
        g.subOrders.push(so);
        g.load += load(so);
    }
    const start = Object.fromEntries(presses.map((p) => [p, (byMachine.get(p) || []).reduce((t, so) => t + load(so), 0)]));
    const { assigned } = shareInks([...inks.values()], presses, start);
    for (const g of inks.values()) for (const so of g.subOrders) put(assigned.get(g.colours), so);

    const known = new Set(MACHINE_LIST);
    const machines = [...byMachine.entries()]
        .map(([machine, list]) => {
            const sorted = [...list].sort(rowOrder);
            return {
                machine,
                subOrders: sorted,
                jobs: batchPlan(sorted),
                load: Math.round(sorted.reduce((t, so) => t + load(so), 0)),
                moved: sorted.filter((so) => movedTo(so, opts.overrides)).length
            };
        })
        .sort((a, b) => (known.has(a.machine) ? MACHINE_LIST.indexOf(a.machine) : 99)
            - (known.has(b.machine) ? MACHINE_LIST.indexOf(b.machine) : 99)
            || a.machine.localeCompare(b.machine));
    return { machines, held, presses };
};

// Lists in the app start with the 16 Dec 2026 production batches; everything
// before was printed off paper, though Grist still shows it waiting.
export const LISTS_START = '2026-12-16';

// The day an order is picked by: its production batch's, or its factory date
// when it has none. Grist dates are midnight UTC.
export const listDay = (so) => {
    const at = num(so?.productionDate || so?.factoryDate);
    return at ? new Date(at * 1000).toISOString().slice(0, 10) : '';
};

// How many orders wait to be printed on each day, for the calendar. Plain,
// misprint and uncut orders are not waiting for a press.
export const waitingByDay = (subOrders) => {
    const counts = new Map();
    for (const so of planMachines(subOrders, { byProduction: true }).machines.flatMap((m) => m.subOrders)) {
        const day = listDay(so);
        counts.set(day, (counts.get(day) || 0) + 1);
    }
    return counts;
};

// The presses to make batches for now: only the ones the person ticked. The
// lists of a date range need not all be made together (user, 25 Dec 2026); an
// order on a press left out gets no batch, so it is offered again next time.
export const chosenPresses = (plan, chosen) => (plan?.machines || [])
    .filter((g) => chosen?.has?.(g.machine) && g.subOrders.length);
