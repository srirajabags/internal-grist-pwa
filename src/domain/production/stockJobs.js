// Readymade handles made for the bags godown, with no order behind them (user,
// 14 Dec 2026: "produced and stored in bags godown irrespective of orders").
//
// A stock batch is one ROLLS TO HANDLES job holding every colour at once. The
// handle machine is 60" wide and cuts thirty 2" rolls side by side, and the app
// runs one job of a batch at a time -- so a job per colour would put two or three
// rolls on a machine built for thirty (user: "all 60 inch should be covered on
// machine"). The job carries its targets on its own row (Stock_Lines, one entry per
// colour and weight) in place of sub-orders. The job screen reads each entry as a
// line standing in for an order, at no production extra, and on completion every
// handle is booked to the bags godown, each colour under its own item.
import { ROLL_CORE_ALLOWANCE } from './productionBatch';

export const STOCK_LABEL = 'For stock · bags godown';
export const HANDLES_PER_BUNDLE = 100;
export const HANDLE_MACHINE_INCHES = 60;
export const HANDLE_ROLL_INCHES = 2;
// Rolls side by side across the machine in one pass.
export const ROLLS_PER_PASS = Math.floor(HANDLE_MACHINE_INCHES / HANDLE_ROLL_INCHES);
// A stitched handle is a 2" x 13" strip; one 1550th of a square metre per square inch.
const HANDLE_SQ_IN = 2 * 13;
const SQ_IN_PER_M2 = 1550;

const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);
const norm = (v) => String(v ?? '').trim().toUpperCase();
const titleCase = (s) => String(s ?? '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

// Stock_Lines as stored: [{ colour, gsm, bundles }].
export const parseStockLines = (v) => {
    let lines = v;
    if (typeof v === 'string') {
        try { lines = JSON.parse(v); } catch { lines = []; }
    }
    return (Array.isArray(lines) ? lines : [])
        .map((l) => ({ colour: norm(l?.colour), gsm: String(num(l?.gsm) || ''), bundles: Math.floor(num(l?.bundles)) }))
        .filter((l) => l.colour && l.bundles > 0);
};

export const isStockJob = (job) => (job?.stockLines?.length || 0) > 0;

// Kg of 2" roll in one bundle of handles at a given GSM (90 GSM: 0.151 kg).
export const kgPerBundle = (gsm) => HANDLES_PER_BUNDLE * HANDLE_SQ_IN * num(gsm) / SQ_IN_PER_M2 / 1000;

// The lines the job screen reads in place of orders, one per colour and weight. A
// stitched bag takes two handles, so the bag count is half the handles; with no
// production extra, the planner's own sums come back to exactly the target bundles.
export const stockSubOrders = (job) => (job?.stockLines || []).map((l, i) => ({
    id: `stock-${job.id}-${i}`,
    shop: `${STOCK_LABEL} · ${titleCase(l.colour)}${l.gsm ? ` ${l.gsm} GSM` : ''}`,
    model: 'STITCHING',
    material: 'NON-WOVEN',
    rollMaterial: 'NW REGULAR',
    qty: l.bundles * HANDLES_PER_BUNDLE / 2,
    qtyType: 'PIECES',
    handleColour: l.colour,
    forStock: true,
    stockColour: l.colour,
    stockGsm: l.gsm
}));

const byAge = (a, b) => num(a.intakeAt) - num(b.intakeAt) || num(a.kg) - num(b.kg);

// Rolls for one colour and weight, the way the planner picks them: oldest first,
// and within that the smallest roll that covers what is left, else the heaviest.
export const pickRolls = (rolls, needKg) => {
    const left = [...rolls].filter((r) => num(r.kg) > 0).sort(byAge);
    const picks = [];
    let covered = 0;
    while (covered < needKg - 1e-9 && left.length > 0) {
        const oldest = num(left[0].intakeAt);
        const sameDay = left.filter((r) => Math.abs(num(r.intakeAt) - oldest) < 86400);
        const remaining = needKg - covered;
        const chosen = sameDay.find((r) => num(r.kg) >= remaining - 1e-9) ?? sameDay[sameDay.length - 1];
        left.splice(left.indexOf(chosen), 1);
        picks.push(chosen);
        covered += num(chosen.kg);
    }
    return { picks, covered };
};

const usableBundles = (kg, gsm) => {
    const per = kgPerBundle(gsm);
    return per > 0 ? Math.floor(num(kg) / (1 + ROLL_CORE_ALLOWANCE) / per + 1e-9) : 0;
};

// What each line of the stock list gets -- its rolls, and the bundles they can
// really make once the core is allowed for -- and how full the machine is.
//
// With `fill`, rolls are added until the machine is covered: the oldest spare roll
// of a colour and weight already on the list goes on, and that line's target rises
// to what all its rolls make. A colour nobody asked for is never added.
export const planStockBatch = (lines, rolls, { fill = false, perPass = ROLLS_PER_PASS } = {}) => {
    const used = new Set();
    const poolOf = (l) => (rolls || []).filter((r) => norm(r.colour) === l.colour && String(num(r.gsm)) === l.gsm);
    const planned = (lines || []).map((line) => {
        const l = { ...line, colour: norm(line.colour), gsm: String(num(line.gsm) || ''), bundles: Math.max(0, Math.floor(num(line.bundles))) };
        const needKg = l.bundles * kgPerBundle(l.gsm) * (1 + ROLL_CORE_ALLOWANCE);
        const { picks } = pickRolls(poolOf(l).filter((r) => !used.has(r.id)), needKg);
        picks.forEach((r) => used.add(r.id));
        return { ...l, needKg, rolls: picks };
    });
    if (fill) {
        let count = planned.reduce((t, p) => t + p.rolls.length, 0);
        while (count < perPass) {
            const spare = planned
                .map((p) => ({ p, r: poolOf(p).filter((r) => !used.has(r.id)).sort(byAge)[0] }))
                .filter((x) => x.r)
                .sort((a, b) => byAge(a.r, b.r));
            if (spare.length === 0) break;
            const { p, r } = spare[0];
            p.rolls.push(r);
            used.add(r.id);
            p.filled = true;
            count += 1;
        }
    }
    const out = planned.map((p) => {
        const rollKg = p.rolls.reduce((t, r) => t + num(r.kg), 0);
        const makes = usableBundles(rollKg, p.gsm);
        const target = p.filled ? Math.max(p.bundles, makes) : Math.min(p.bundles, makes);
        return { ...p, rollKg, canMake: target, short: Math.max(p.bundles - target, 0), added: Math.max(target - p.bundles, 0) };
    });
    const rollCount = out.reduce((t, p) => t + (p.canMake > 0 ? p.rolls.length : 0), 0);
    return {
        lines: out,
        rollCount,
        perPass,
        covered: rollCount >= perPass,
        inchesCovered: Math.min(rollCount, perPass) * HANDLE_ROLL_INCHES
    };
};
