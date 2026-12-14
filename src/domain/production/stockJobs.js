// Jobs that make readymade handles for the bags godown, with no order behind them
// (user, 14 Dec 2026: "produced and stored in bags godown irrespective of orders").
//
// A stock job is an ordinary ROLLS TO HANDLES job -- rolls collected, cut, completed
// the same way -- that carries its own target instead of sub-orders: Stock_Bundles
// and Stock_Colour on the job row. The job screen reads it as one line standing in
// for an order, so every figure it shows (to produce, kg of roll, bundles) comes
// from the same arithmetic as a real handle order, and all of the output is booked
// to the bags godown.
import { ROLL_CORE_ALLOWANCE } from './productionBatch';

export const STOCK_LABEL = 'For stock · bags godown';
export const HANDLES_PER_BUNDLE = 100;
// A stitched handle is a 2" x 13" strip; one 1550th of a square metre per square inch.
const HANDLE_SQ_IN = 2 * 13;
const SQ_IN_PER_M2 = 1550;

const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);
const norm = (v) => String(v ?? '').trim().toUpperCase();

export const isStockJob = (job) => num(job?.stockBundles) > 0;

// Kg of 2" roll in one bundle of handles at a given GSM (90 GSM: 0.151 kg).
export const kgPerBundle = (gsm) => HANDLES_PER_BUNDLE * HANDLE_SQ_IN * num(gsm) / SQ_IN_PER_M2 / 1000;

// The line the job screen reads in place of an order. A stitched bag takes two
// handles, so the bag count is half the handles; with no production extra on a
// stock job, the planner's own sums then come back to exactly the target bundles.
export const stockSubOrder = (job) => ({
    id: `stock-${job.id}`,
    shop: STOCK_LABEL,
    model: 'STITCHING',
    material: 'NON-WOVEN',
    rollMaterial: 'NW REGULAR',
    qty: num(job.stockBundles) * HANDLES_PER_BUNDLE / 2,
    qtyType: 'PIECES',
    handleColour: job.stockColour || job.colour || '',
    forStock: true
});

// Rolls for one colour and weight, the way the planner picks them: oldest first,
// and within that the smallest roll that covers what is left, else the heaviest.
export const pickRolls = (rolls, needKg) => {
    const left = [...rolls].filter((r) => num(r.kg) > 0)
        .sort((a, b) => num(a.intakeAt) - num(b.intakeAt) || num(a.kg) - num(b.kg));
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

// What each line of the stock list gets: its rolls, and how many bundles they can
// really make once the core is allowed for. A roll goes to one line only.
export const planStockJobs = (lines, rolls) => {
    const used = new Set();
    return (lines || []).map((line) => {
        const bundles = Math.max(0, Math.floor(num(line.bundles)));
        const colour = norm(line.colour);
        const gsm = String(num(line.gsm) || '');
        const perBundle = kgPerBundle(gsm);
        const needKg = bundles * perBundle * (1 + ROLL_CORE_ALLOWANCE);
        const pool = (rolls || []).filter((r) => norm(r.colour) === colour && String(num(r.gsm)) === gsm && !used.has(r.id));
        const { picks, covered } = pickRolls(pool, needKg);
        picks.forEach((r) => used.add(r.id));
        const usable = covered / (1 + ROLL_CORE_ALLOWANCE);
        const canMake = perBundle > 0 ? Math.min(bundles, Math.floor(usable / perBundle + 1e-9)) : 0;
        return {
            ...line,
            colour,
            gsm,
            bundles,
            needKg,
            rolls: picks,
            rollKg: covered,
            canMake,
            short: bundles - canMake
        };
    });
};
