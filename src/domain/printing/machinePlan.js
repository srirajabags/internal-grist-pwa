// The day's printing laid out the way the batches will be made: one batch per
// press, a job per ink set on it, an output per shop.
//
//   - every order goes to the press its kind suggests (printingMachines.js),
//     unless the person making the batches moved it there by hand, or moved its
//     whole shop (user, 22 Dec 2026: "give option to select machine or add that
//     particular shops to particular machine"), or sent a whole single colour
//     ink to another press for the day (user, 28 Dec 2026: blue and green are
//     sometimes printed on the two colour machine)
//   - single colour inks have a fixed press (INK_HOMES; user, 28 Dec 2026):
//     black and brown on one, red to violet on another, blue and green on the
//     two colour machine. With one single colour press running it takes both
//     of the first two
//   - any other ink is shared between the single colour presses running that
//     day, which the person says (user, 22 Dec 2026). It is shared by ink: an
//     ink never splits across two presses, since each is dressed once per ink
//   - plain bags are left out (user, 22 Dec 2026)
//
// Sharing by ink: the biggest ink set first, each to the press with the least
// work so far -- so one heavy colour does not leave a press idle. Work is
// counted in bags (printLoad), every bag being one impression. A per-shift
// minimum per press is still to come from the user.

import {
    MACHINES, MACHINE_LIST, SINGLE_PRESSES, singlePress, machineKind, suggestedMachine,
    printingState, colourKey, inkHome, AWAITING_RUN, byColour, needsProduction, NOT_IN_PRODUCTION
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
        const suggested = suggestedMachine(so);
        const home = suggested === MACHINES.SINGLE ? inkHome(colourKey(so)) : null;
        let target = movedTo(so, opts.overrides) || home || suggested;
        const running = (m) => machineKind(m) !== MACHINES.SINGLE || presses.includes(m);
        // A move to a single press that is not running today falls back to the
        // ink's own press, and failing that joins the shared pool.
        if (target !== MACHINES.SINGLE && !running(target) && home) target = home;
        if (target === MACHINES.SINGLE || !running(target)) pool.push(so);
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

const dayOf = (v) => (num(v) ? new Date(num(v) * 1000).toISOString().slice(0, 10) : '');

// What the lists are made from (user, 28 Dec 2026: dates were confusing, and the
// lists should match the production batch's own printing list):
//
//   pending   listed before and set aside, whatever batch cut them
//   batches   each production batch with orders still to list, oldest first
//   covers    plastic, stereo and dark box bags, which no batch cuts
//   uncut     cloth orders not in a production batch yet; shown, never listed
//
// Plain and misprint orders are in none of them.
export const waitingGroups = (subOrders, awaitingRun) => {
    const plan = planMachines(subOrders, { byProduction: true, awaitingRun });
    const pending = [];
    const covers = [];
    const batches = new Map();
    for (const so of plan.machines.flatMap((m) => m.subOrders)) {
        if (so.pendingReason) { pending.push(so); continue; }
        if (!so.productionBatch) { covers.push(so); continue; }
        if (!batches.has(so.productionBatch)) {
            batches.set(so.productionBatch, { id: so.productionBatch, day: dayOf(so.productionDate), type: so.productionType, orders: [] });
        }
        batches.get(so.productionBatch).orders.push(so);
    }
    return {
        pending, covers,
        batches: [...batches.values()].sort((a, b) => a.day.localeCompare(b.day) || a.id - b.id),
        uncut: plan.held.filter((h) => h.state === NOT_IN_PRODUCTION).map((h) => h.so)
    };
};

// The covers by press and factory date. Plastic production is not entered in
// Grist yet, so their lists are picked by factory date (user, 2 Jan 2027); a date
// not picked stays here for a later list.
export const coverDays = (covers) => {
    const presses = new Map();
    for (const so of covers || []) {
        const machine = suggestedMachine(so);
        if (!presses.has(machine)) presses.set(machine, new Map());
        const days = presses.get(machine);
        const day = dayOf(so.factoryDate);
        if (!days.has(day)) days.set(day, { key: `${machine}|${day}`, day, orders: [] });
        days.get(day).orders.push(so);
    }
    return [...presses].sort((a, b) => MACHINE_LIST.indexOf(a[0]) - MACHINE_LIST.indexOf(b[0]))
        .map(([machine, days]) => ({ machine, days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)) }));
};

// The factory dates in a set of orders, since the office speaks of a list by
// those (user, 28 Dec 2026): the days with most orders, in date order, and how
// many orders are on other days.
export const factoryDays = (orders, most = 4) => {
    const counts = new Map();
    for (const so of orders || []) {
        const day = dayOf(so.factoryDate);
        if (day) counts.set(day, (counts.get(day) || 0) + 1);
    }
    const top = [...counts].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0])).slice(0, most);
    return {
        days: top.sort((a, b) => a[0].localeCompare(b[0])).map(([day, orders_]) => ({ day, orders: orders_ })),
        others: [...counts.values()].reduce((t, n) => t + n, 0) - top.reduce((t, [, n]) => t + n, 0)
    };
};

// The presses to make batches for now: only the ones the person ticked. The
// lists of a date range need not all be made together (user, 25 Dec 2026); an
// order on a press left out gets no batch, so it is offered again next time.
export const chosenPresses = (plan, chosen) => (plan?.machines || [])
    .filter((g) => chosen?.has?.(g.machine) && g.subOrders.length);
