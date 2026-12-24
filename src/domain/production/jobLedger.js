// What a job actually moved, and what it turned that into.
//
// Read entirely from the transactions the job left behind, never from figures
// mirrored onto the job row -- a mirror can disagree with the ledger, and when it
// does there is no way to tell which is lying. The same three numbers appear on
// the job page and in the batch summary because both call this.

import { countToKg, countUnitFor } from '../inventory/txnDisplay';
import { PRINTING_AREA } from '../inventory/godown';

const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);
const round = (v) => Math.round(num(v) * 100) / 100;

// What one produced line weighs.
//
// Sheets and patty are booked by COUNT, with the weight column left at zero --
// that is how the godown keeps them. Summing the weight column alone therefore
// reports a sheet job as having produced nothing, and hands its entire roll to
// wastage. Where there is no booked weight, it is derived from the article's own
// geometry, the same conversion the stock views use.
export const lineKg = (line) => {
    const booked = num(line?.kg);
    if (booked > 0) return booked;
    return countToKg({
        w: line?.w, h: line?.h, gsm: line?.gsm,
        type: line?.type, name: line?.code, count: num(line?.cnt)
    });
};

// Which way a line moved: +1 for an article the job put down, -1 for ready stock
// it drew off the bags-godown shelf. Lines from before the column existed are
// all output, which is what they were selected as.
export const lineDir = (line) => (num(line?.dir) < 0 ? -1 : 1);

// The ready-made stock a job pulled instead of cutting. Read from the lines
// rather than from the job's own column, because that column sums the weight
// field and sheets, patty and handles are booked by count against a weight of
// zero -- so on exactly the jobs where it matters it reports nothing.
export const drawnKg = (job) =>
    round((job?.outputLines || [])
        .filter((l) => lineDir(l) < 0)
        .reduce((t, l) => t + lineKg(l), 0));

// Roll taken out, less what came back, less what was made from it. Whatever is
// unaccounted for was consumed by the run.
//
// `collected` counts raw roll only: ready-made stock a job pulled off the shelf
// was never cut from, so charging it to wastage would invent a loss.
export const jobLedger = (job) => {
    // Roll only, and already so: the query counts a LESS towards this one when
    // the item is a roll, so ready-made stock the job drew is not in it and has
    // nothing to be taken back out.
    const collected = round(job?.collectedKg);
    // From the lines, so counted output is weighed rather than read as zero, and
    // netted, so ready stock walked to the printing area does not read as having
    // been made -- the trip books an ADD there that is otherwise indistinguishable
    // from output. The column total is the fallback for a job whose lines did not
    // come through.
    const lines = job?.outputLines || [];
    const produced = round(lines.length > 0
        ? lines.reduce((t, l) => t + lineKg(l) * lineDir(l), 0)
        : num(job?.producedKg));
    const returned = round(job?.returnedKg);
    return {
        collected,
        produced,
        returned,
        wastage: round(collected - produced - returned),
        // Nothing has been booked yet, so the row has nothing to say rather than
        // three zeroes that look like a finished job which produced nothing.
        empty: collected === 0 && produced === 0 && returned === 0
    };
};

// The size a produced line is stocked at. Finished goods carry it on the item
// code -- a 16x20 bag and a 14x18 bag are different codes -- so this is the code's
// own dimensions, not anything inferred from the order.
export const lineSize = (line) => {
    const w = String(line?.w ?? '').trim();
    const h = String(line?.h ?? '').trim();
    if (w && h) return `${w}″ × ${h}″`;
    return w ? `${w}″` : '';
};

// Match a produced line to the line of the plan it answers. Both carry the
// article's own dimensions -- the plan from the order, the transaction from the
// item code it was booked against -- so the size is the join.
const sizeKey = (w, h) => {
    const a = String(w ?? '').trim();
    const b = String(h ?? '').trim();
    return a && b ? `${Number(a)}X${Number(b)}` : a ? `${Number(a)}` : '';
};

// One row per article produced, whatever the job type's breakdown happens to be:
// sheet sizes for a sheet job, model and bag size for DCUT, the strip for patty.
// It needs no per-type rule because the item each line was booked against already
// carries that distinction -- which is exactly why output is booked per size.
//
// Several transactions land on one article (the printing-area share and the
// surplus to the bags godown are two rows), so they are summed back together and
// the split kept alongside.
// `plan` is jobWorkPlan(job); pass it to have each row carry what was asked for
// beside what was made. That comparison is the reason to look at a finished job at
// all -- a run can hit its total and still miss a size, because the sizes are cut
// in sequence from one roll and the last one cut absorbs whatever the earlier ones
// and the cutting waste left over.
export const outputBreakdown = (job, plan = null) => {
    const byItem = new Map();
    for (const line of job?.outputLines || []) {
        const key = String(line.item ?? line.code ?? '');
        if (!key) continue;
        if (!byItem.has(key)) {
            byItem.set(key, {
                key,
                item: line.item,
                code: line.code,
                type: line.type,
                w: line.w,
                h: line.h,
                gsm: line.gsm,
                size: lineSize(line),
                kg: 0,
                count: 0,
                drawnKg: 0,
                drawnCount: 0,
                counted: false,
                byLocation: {}
            });
        }
        const row = byItem.get(key);
        const dir = lineDir(line);
        const kg = lineKg(line);
        row.kg += kg * dir;
        row.count += num(line.cnt) * dir;
        row.counted = row.counted || num(line.cnt) > 0;
        if (dir < 0) {
            row.drawnKg += kg;
            row.drawnCount += num(line.cnt);
        }
        // A drawn line is booked out of the bags godown, but the trip that books
        // it puts the goods in the printing area (collectFinishedStock sends them
        // nowhere else), so that is the share it has to come off. Netting it at
        // its own location instead would show the shelf as having been handed
        // stock it never saw.
        const loc = dir < 0 ? PRINTING_AREA : (line.loc || 'UNKNOWN');
        row.byLocation[loc] = round((row.byLocation[loc] || 0) + kg * dir);
    }
    // What the plan asked of each size, keyed the same way -- and by article
    // type as well, because a DCUT job cuts D-cut and handle bags of the SAME size
    // from one roll. Keyed on size alone, job 139-1279's 22 kg of 14x16 handle and
    // 5.5 kg of 14x16 D-cut were added into one 27.5 kg target, and each of the
    // two sizes was then measured against both orders: 8.5 kg of D-cut against
    // 5.5 asked read as 19 kg short. The size-only total stays as a fallback for a
    // plan line that carries no type, or a type the booked code spells otherwise.
    // A model-number sheet is cut as a plain sheet -- the number is printed on it
    // afterwards -- so the floor rightly books what came off the machine as SHEET.
    // Job 172-1602: the plan called its 16x19 line MODEL NUMBER SHEET because the
    // job held model orders, so the 7,810 plain sheets cut were measured against
    // the whole 8,140 (blind to the 350 W22 sheets off the shelf), and the model
    // row read 0 / 7,790. One article family on both sides.
    const typeOf = (t) => {
        const u = String(t ?? '').trim().toUpperCase();
        return u === 'MODEL NUMBER SHEET' ? 'SHEET' : u;
    };
    const wanted = new Map();
    const wantedByType = new Map();
    const addTo = (map, key, g) => {
        const prev = map.get(key) || { count: 0, kg: 0 };
        map.set(key, {
            count: prev.count + Math.ceil(num(g.made) - 1e-9),
            kg: prev.kg + num(g.qty)
        });
    };
    for (const g of plan?.sizeGroups || []) {
        const key = g.sizeTag || sizeKey(g.dims?.w, g.dims?.h);
        if (!key) continue;
        addTo(wanted, key, g);
        if (typeOf(g.outputType)) addTo(wantedByType, `${typeOf(g.outputType)}|${key}`, g);
    }
    const wantFor = (r) => {
        const key = sizeKey(r.w, r.h);
        return (typeOf(r.type) && wantedByType.get(`${typeOf(r.type)}|${key}`)) || wanted.get(key) || null;
    };

    // First, each article in its own unit against the target it answers.
    const base = [...byItem.values()].map((r) => {
        const want = wantFor(r);
        // Compare in whatever unit the article is actually counted in: a sheet
        // job is short by sheets, a bag job by kilos.
        const byCount = r.counted && num(want?.count) > 0;
        return {
            r,
            want,
            byCount,
            made: byCount ? r.count : round(r.kg),
            drawn: byCount ? r.drawnCount : r.drawnKg,
            target: want ? (byCount ? want.count : num(want.kg)) : null
        };
    });

    // The plan covers the whole requirement, ready stock included, but `made` is
    // only what came off the machine. Charging the machine with the part answered
    // off the shelf would report a job that filled its order exactly as short by
    // whatever it did not have to cut.
    //
    // One target can be answered by more than one article: job 145-1334 took 100
    // ready 16x21 VIRGIN sheets off the shelf and cut 3,200 16x21 REGULAR ones for
    // a 3,300-sheet line. Measured one article at a time, the shelf sheets read
    // "0 / 3,200, 3,200 short" and the cut ones "3,200 / 3,300, 100 short", when
    // the line was met exactly. So the shelf draws of every article on a target
    // come off it together, and what is left is asked of the articles that were
    // cut -- not of one that only came off the shelf.
    const asked = new Map();
    const groups = new Map();
    for (const b of base) {
        if (!b.want) continue;
        if (!groups.has(b.want)) groups.set(b.want, []);
        groups.get(b.want).push(b);
    }
    for (const g of groups.values()) {
        const oneUnit = g.every((b) => b.byCount === g[0].byCount);
        if (g.length === 1 || !oneUnit) {
            for (const b of g) asked.set(b, Math.max(0, b.byCount ? b.target - b.drawn : round(b.target - b.drawn)));
            continue;
        }
        const byCount = g[0].byCount;
        const left = Math.max(0, g[0].target - g.reduce((t, b) => t + num(b.drawn), 0));
        let cut = g.filter((b) => !(b.made === 0 && b.drawn > 0));
        if (cut.length === 0) cut = [g[0]];
        for (const b of g) asked.set(b, 0);
        const madeTotal = cut.reduce((t, b) => t + Math.max(0, num(b.made)), 0);
        let given = 0;
        cut.forEach((b, i) => {
            const last = i === cut.length - 1;
            const share = madeTotal > 0 ? Math.max(0, num(b.made)) / madeTotal : 1 / cut.length;
            const part = last ? left - given : (byCount ? Math.round(left * share) : round(left * share));
            given += part;
            asked.set(b, byCount ? part : round(part));
        });
    }

    return base
        .map((b) => {
            const { r, byCount, made } = b;
            const a = b.want ? asked.get(b) : null;
            return {
                ...r,
                kg: round(r.kg),
                count: round(r.count),
                // Named outright: "800 / 1100" says nothing on its own, and
                // sheets, bundles and kilos all appear in the same list.
                unit: byCount ? countUnitFor(r.type, r.code) : 'kg',
                made,
                asked: a,
                // Only a genuine shortfall, not rounding noise on a kilo figure.
                short: a != null && a - made > (byCount ? 0 : 0.005)
                    ? round(a - made) : 0
            };
        })
        // An article the job was handed off the shelf and made none of has nothing
        // to report: "0 / 0" in a list of what the run produced reads as a failure
        // rather than as a size that never needed cutting. Keyed on the shortfall
        // rather than on what was asked, so a size the plan wanted and the run
        // missed survives -- there `short` is what is left over the drawn stock.
        .filter((r) => !(r.made === 0 && r.short === 0 && (r.drawnCount > 0 || r.drawnKg > 0)))
        .sort((a, b) => b.short - a.short || b.kg - a.kg || String(a.size).localeCompare(String(b.size)));
};

// The batch's own totals: the jobs' figures added up, so the summary and the rows
// beneath it can never disagree.
export const batchLedger = (jobs = []) => (jobs || []).reduce((t, job) => {
    const l = jobLedger(job);
    return {
        collected: round(t.collected + l.collected),
        produced: round(t.produced + l.produced),
        returned: round(t.returned + l.returned),
        wastage: round(t.wastage + l.wastage)
    };
}, { collected: 0, produced: 0, returned: 0, wastage: 0 });
