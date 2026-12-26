// The printing plate register: what a plate is good for, where it lives, and
// what may happen to it next.
//
// A plate is made for one customer's design and kept for their repeat orders.
// It lives on a rack lettered by the customer's city (a Kurnool shop's plates
// on rack K), in a numbered slot -- K-1290 -- and the office writes that code at
// the end of the shop's name (rackCodes.js). A printing batch takes its plates
// off the racks, and each comes back after the job -- or is retired, when it is
// worn out or was never meant to be kept.
//
// Every change to a plate is written twice in one bundle: the plate row says
// where it is now, the movement row says what happened and who did it. The
// register is what the rack checker trusts; the log is how a missing plate is
// traced.

import { KIND } from './rackCodes.js';
import { plateSets, setsOf, setKey } from './plateSets.js';

const norm = (v) => String(v ?? '').trim().toUpperCase();
const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);

export const PLATES_TABLE = 'Printing_Plates';
export const MOVEMENTS_TABLE = 'Printing_Plate_Movements';
// One row per physical plate or stereo of a design (plateSets.js).
export const SIDES_TABLE = 'Plate_Sides';
export const PLATES_INCHARGE = 'PRINTING PLATES INCHARGE';
// Checks plates and nothing else: found, not found, and a photo for a plate with
// no picture (user, 7 Dec 2026). Grist's rules allow this role no other write,
// so the page offers it no other button.
export const PLATES_CHECKER = 'PLATES CHECKER';
export const CHECKER_ACTIONS = ['VERIFIED', 'NOT_FOUND'];
export const isCheckOnly = (roles = []) =>
    roles.includes(PLATES_CHECKER) && !roles.includes('OWNER') && !roles.includes(PLATES_INCHARGE);

// A company plate prints a model design (F12, M3, ...) on plain sheets for
// every customer's model-number order, on the multi-colour machine (user,
// 12 Nov 2026). It belongs to no shop and no city rack, so it is found by the
// design it prints, never by customer.
export const COMPANY_PLATE = 'COMPANY';

export const STATUS = {
    UNVERIFIED: 'TO BE VERIFIED',
    IN_RACK: 'IN RACK',
    ISSUED: 'ISSUED',
    NOT_FOUND: 'NOT FOUND',
    DAMAGED: 'DAMAGED',
    DISCARDED: 'DISCARDED'
};
export const STATUS_LIST = Object.values(STATUS);

// A plate that has left the register for good. Nothing is offered for these:
// not a pick, not a repeat order.
export const isRetired = (plate) => [STATUS.DAMAGED, STATUS.DISCARDED].includes(norm(plate?.status));

// Plastic-cover and BOPP plates are thrown away after the run, digital plates
// included; stereos of any material, and non-woven plates, are kept (user,
// 1 Nov 2026).
export const isReusable = ({ material, plateType } = {}) => {
    if (norm(plateType) === KIND.STEREO) return true;
    return !['PLASTIC', 'BOPP LAMINATED'].includes(norm(material));
};

// Which kind of plate an order prints with: a stereo, a digital plate for a
// full-colour design, or an ordinary plate. Null for an order that uses none.
export const kindOfOrder = (so) => {
    const plate = norm(so?.plate);
    if (plate === 'STEREO') return KIND.STEREO;
    if (plate !== 'PLATE') return null;
    return norm(so?.print) === 'MULTI COLOUR' ? KIND.DIGITAL : KIND.PLATE;
};

// How long a plate lasts from the day it was made (user, 5 Nov 2026): plates
// six months, digital plates a year, stereos for good. The same rule is the
// Expires_On formula in Grist (create-printing-tables.mjs) -- change both.
export const EXPIRY_MONTHS = { [KIND.PLATE]: 6, [KIND.DIGITAL]: 12, [KIND.STEREO]: null };

// The records start in October 2025. A plate used since then with no making
// order on record was made before it, so this is the latest it can have been
// made -- and its expiry is "by" that date plus its months.
export const RECORDS_START = Date.UTC(2025, 9, 1) / 1000;

// The day a plate expires, as epoch seconds at UTC midnight like a Grist Date,
// or null when it never does or nothing is known of it. `bound` says the date
// is the latest it can be, for a plate made before the records.
export const expiry = (plate) => {
    const months = EXPIRY_MONTHS[norm(plate?.plateType)];
    if (!months) return null;
    const made = num(plate?.madeOn);
    const madeBefore = !made && num(plate?.lastUsedOn) > 0;
    if (!made && !madeBefore) return null;
    const d = new Date((made || RECORDS_START) * 1000);
    d.setUTCMonth(d.getUTCMonth() + months);
    return { on: d.getTime() / 1000, bound: madeBefore };
};

export const expiresOn = (plate) => expiry(plate)?.on ?? null;

// Whether a plate is past its expiry on `today` (epoch seconds).
export const isExpired = (plate, today) => {
    const until = expiresOn(plate);
    return until != null && num(today) >= until;
};

// The rack a plate belongs on: the first letter of the shop's city. Blank when
// the city does not start with a letter, so nobody is sent to a rack that does
// not exist.
export const rackFor = (city) => {
    const first = norm(city).charAt(0);
    return /^[A-Z]$/.test(first) ? first : '';
};

export const RACKS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

// Sizes as smaller x bigger, the way the factory writes them.
const dims = (w, h) => [num(w), num(h)].sort((a, b) => a - b);

// Whether a plate made for one bag will print on another. A plate fits any bag
// as big or bigger in both directions; it hangs off the edge of a smaller one.
// Unknown when either size is missing -- the person confirming looks at it.
export const plateFits = (plate, bag) => {
    const [pa, pb] = dims(plate?.bagW, plate?.bagH);
    const [ba, bb] = dims(bag?.bagW, bag?.bagH);
    if (!pa || !pb || !ba || !bb) return null;
    return pa <= ba && pb <= bb;
};

// What may happen to a plate in each state, and the state it leaves it in.
//
// VERIFIED is the rack check: a person found it where the register says, and
// nothing about its place changes -- the checker only confirms, never types a
// slot (user, 5 Nov 2026). A plate somewhere else is MOVED. A plate can be
// picked for a job before anyone has checked its rack -- finding it in its slot
// is the check -- so ISSUED also takes an unverified plate.
export const ACTIONS = {
    VERIFIED: { from: [STATUS.UNVERIFIED, STATUS.IN_RACK, STATUS.NOT_FOUND], to: STATUS.IN_RACK },
    MOVED: { from: [STATUS.IN_RACK], to: STATUS.IN_RACK, needsPlace: true },
    NOT_FOUND: { from: [STATUS.UNVERIFIED, STATUS.IN_RACK], to: STATUS.NOT_FOUND },
    ISSUED: { from: [STATUS.IN_RACK, STATUS.UNVERIFIED, STATUS.NOT_FOUND], to: STATUS.ISSUED },
    // Back to the slot the register has for it; nobody types a number.
    RETURNED: { from: [STATUS.ISSUED], to: STATUS.IN_RACK },
    DAMAGED: { from: [STATUS.IN_RACK, STATUS.ISSUED, STATUS.UNVERIFIED], to: STATUS.DAMAGED },
    DISCARDED: { from: [STATUS.IN_RACK, STATUS.ISSUED, STATUS.UNVERIFIED, STATUS.NOT_FOUND, STATUS.DAMAGED], to: STATUS.DISCARDED }
};
export const ACTION_LIST = ['ADDED', ...Object.keys(ACTIONS)];

// Moving, issuing and returning happen to the whole plate -- its design, all
// its sides together -- never to one side (user, 15 Nov 2026: "plate movements
// will always be at plate level not at individual side level"). The checks --
// found, not found, damaged, discarded -- are each side's own.
export const PLATE_LEVEL = ['MOVED', 'ISSUED', 'RETURNED'];
export const isPlateLevel = (action) => PLATE_LEVEL.includes(action);

export const canDo = (plate, action) => Boolean(ACTIONS[action]?.from.includes(norm(plate?.status)));

// Why an action cannot be done, or null when it can.
// A slot is a whole number, written after the rack letter (K-1290).
const slotNumber = (slot) => {
    const n = Number(String(slot ?? '').trim());
    return Number.isInteger(n) && n > 0 ? n : null;
};

export const actionProblem = (plate, action, { rack, slot } = {}) => {
    const rule = ACTIONS[action];
    if (!rule) return `Unknown action ${action}.`;
    if (!canDo(plate, action)) return `A plate that is ${norm(plate?.status) || 'unknown'} cannot be ${action.toLowerCase().replace('_', ' ')}.`;
    if (rule.needsPlace && (!/^[A-Z]$/.test(norm(rack)) || !slotNumber(slot))) return 'Say which rack and slot number it is in.';
    return null;
};

// The Grist bundle for one check on one side (plateSets.js): the side's new
// state and the movement that explains it, naming the design and the side,
// applied whole or not at all. Plate-level actions go through
// designActionBundle.
// `stereoSize` is what the person measured while they had a stereo in hand,
// written to the design (both stereos of a design are one size) only when given.
export const plateActionBundle = (plate, action, { notes, stereoSize, jobId } = {}) => {
    if (isPlateLevel(action)) throw new Error(`${action} moves the whole plate, not one side.`);
    const problem = actionProblem(plate, action);
    if (problem) throw new Error(problem);
    const rule = ACTIONS[action];
    const side = { Status: rule.to, Issued_To_Job: null };
    if (action === 'VERIFIED') side.Verified = true;
    const stereo = String(stereoSize ?? '').trim();
    return [
        ['UpdateRecord', SIDES_TABLE, num(plate.id), side],
        ...(stereo ? [['UpdateRecord', PLATES_TABLE, setKey(plate), { Stereo_Size: stereo }]] : []),
        ['AddRecord', MOVEMENTS_TABLE, null, {
            Plate: setKey(plate),
            Side: num(plate.id),
            Action: action,
            Status_After: rule.to,
            Rack: norm(plate.rack),
            Slot: slotNumber(plate.slot) || null,
            // The job it came back from, when it is retired after one.
            Printing_Job: num(jobId) || null,
            Notes: notes || ''
        }]
    ];
};

// The Grist bundle for a plate-level action -- moved, issued, returned -- on
// one design: each of `sides` (the design's sides it applies to) takes its new
// state, the design its new place when it moved, and one movement for the
// plate records it, naming no side.
export const designActionBundle = (sides, action, { rack, slot, jobId, notes } = {}) => {
    if (!isPlateLevel(action)) throw new Error(`${action} is checked side by side, not for the whole plate.`);
    const list = (sides || []).filter(Boolean);
    if (!list.length) throw new Error('No plate to move.');
    const designId = setKey(list[0]);
    if (list.some((p) => setKey(p) !== designId)) throw new Error('These sides belong to different plates.');
    for (const p of list) {
        const problem = actionProblem(p, action, { rack, slot });
        if (problem) throw new Error(problem);
    }
    const rule = ACTIONS[action];
    // A move changes only where the design lives; its sides stay as they are.
    const sideUpdates = action === 'MOVED' ? [] : list.map((p) => {
        const fields = { Status: rule.to };
        // An issued plate names the job holding it, so a missing one can be
        // chased; once it is back, it names nothing.
        fields.Issued_To_Job = action === 'ISSUED' ? num(jobId) || null : null;
        // Taking a plate out of its slot proves it was there, the same as the check.
        if (action === 'ISSUED' && norm(p.status) !== STATUS.IN_RACK) fields.Verified = true;
        return ['UpdateRecord', SIDES_TABLE, num(p.id), fields];
    });
    const place = rule.needsPlace ? { Rack: norm(rack), Slot: slotNumber(slot) } : null;
    return [
        ...sideUpdates,
        ...(place ? [['UpdateRecord', PLATES_TABLE, designId, place]] : []),
        ['AddRecord', MOVEMENTS_TABLE, null, {
            Plate: designId,
            Action: action,
            Status_After: rule.to,
            Rack: place?.Rack ?? norm(list[0].rack),
            Slot: place?.Slot ?? (slotNumber(list[0].slot) || null),
            Printing_Job: num(jobId) || null,
            Notes: notes || ''
        }]
    ];
};

// What happens to a plate when its job is done: back on the rack, or retired.
// A plate the material says is single-use is discarded whatever condition it is
// in; a kept plate the operator marked worn out is retired as damaged.
export const PLATE_CONDITION = { REUSABLE: 'REUSABLE', DAMAGED: 'DAMAGED' };

export const afterJobAction = (plate, condition) => {
    if (!isReusable(plate)) return 'DISCARDED';
    return norm(condition) === PLATE_CONDITION.DAMAGED ? 'DAMAGED' : 'RETURNED';
};

// The plate a sub-order prints with: the one made for it (a new design's
// plate, registered when first picked), or the old plate the office confirmed
// it reuses.
//
// Failing both, the customer's likeliest plate for it -- the size shortlist's
// first, as on the repeat-orders screen. A repeat order confirmed in Grist
// before the register existed names no plate, and registering a "new" one for
// it would put a second row on a plate already in the rack. The incharge sees
// which plate is offered before taking it.
//
// Retired plates are never offered, and an order left with none is reported --
// it cannot run.
// The company plate for a model design, still kept.
export const companyPlatesFor = (model, plates) => (plates || [])
    .filter((p) => !isRetired(p) && norm(p.plateType) === COMPANY_PLATE && norm(p.modelDesign) === norm(model));

export const platesForSubOrder = (so, plates) => {
    const soId = num(so?.id);
    // Sub_Orders.Reused_Plates names designs; a design runs on all its live sides.
    const reused = new Set((so?.reusedPlates || []).map(num));
    const live = (plates || []).filter((p) => !isRetired(p));
    const own = live.filter((p) => (soId && num(p.sourceSubOrder) === soId) || reused.has(setKey(p)));
    if (own.length || !so?.customer) return own;
    // The whole design: a two-plate design runs on both its plates.
    const { shortlist } = repeatShortlist(so, live, 0);
    return shortlist.length ? shortlist[0].plates : [];
};

// The same plates as the pick list, a row per order, which is what is ticked off
// at the racks (user, 26 Dec 2026). A plate two orders share shows on both. In
// walking order: rack, then slot; orders with no plate yet come last.
export const collectionRows = (jobs, plates) => {
    const rows = [];
    for (const job of jobs || []) {
        if (job.modelDesign) { rows.push({ key: `job-${job.id}`, job, so: null, plates: companyPlatesFor(job.modelDesign, plates) }); continue; }
        for (const so of job.subOrders || []) rows.push({ key: `${job.id}-${so.id}`, job, so, plates: platesForSubOrder(so, plates) });
    }
    const rack = (r) => (r.plates.length ? norm(r.plates[0].rack) : '\uffff');
    const slot = (r) => slotNumber(r.plates[0]?.slot) ?? Infinity;
    const at = (a, b) => (a === b ? 0 : a < b ? -1 : 1);
    return rows.sort((a, b) => at(rack(a), rack(b)) || at(slot(a), slot(b)) || num(a.so?.id) - num(b.so?.id));
};

// Where the collector finds each order's plate (user, 26 Dec 2026): an old one in
// the plates godown, or a new one the office ordered from a vendor for this very
// order -- which has reached the factory or has not (Plate_Orders says how many
// came: "1" or "2").
export const vendorPlatesQuery = (subOrderIds) => {
    const ids = [...new Set((subOrderIds || []).map(num).filter(Boolean))];
    if (!ids.length) return null;
    return {
        sql: `SELECT po.Sub_Order_in_Context AS so_id, po.Received_At_Factory AS came, po.Plate_Orders_Batch AS vendor_batch,
                     pb.Batch_Date AS ordered_on, t.Name AS vendor
              FROM Plate_Orders po
              LEFT JOIN Plates_Order_Batches pb ON pb.id = po.Plate_Orders_Batch
              LEFT JOIN Team t ON t.id = pb.Provider
              WHERE po.Sub_Order_in_Context IN (${ids.map(() => '?').join(',')})`,
        args: ids
    };
};

export const SOURCE = { OLD: 'OLD', ARRIVED: 'NEW ARRIVED', AWAITED: 'NEW AWAITED' };
export const SOURCE_LIST = Object.values(SOURCE);
export const plateSource = (so, own, vendorRows) => {
    const orders = (vendorRows || []).filter((r) => num(r.so_id) === num(so?.id));
    const sent = orders.filter((r) => num(r.vendor_batch));
    if (sent.length) {
        const latest = sent.reduce((a, b) => (num(b.vendor_batch) > num(a.vendor_batch) ? b : a));
        const came = sent.some((r) => num(r.came) > 0);
        return { kind: came ? SOURCE.ARRIVED : SOURCE.AWAITED, vendor: latest.vendor || '', orderedOn: num(latest.ordered_on) || null };
    }
    // No plate on the register, none ordered, and not a repeat order: it has
    // still to be made.
    if (!own?.length && norm(so?.oldPlateAvailable) !== 'YES') return { kind: SOURCE.AWAITED, vendor: '', orderedOn: null };
    return { kind: SOURCE.OLD, vendor: '', orderedOn: null };
};

// The pick list for a batch, in walking order: rack, then slot, then plate.
// A job is one shop's orders in one colour, so its plates are those of each of
// its orders, each taken once. Every order with no plate to pick is flagged
// rather than left off, so the gap shows before the machine is dressed.
export const pickList = (jobs, plates) => {
    const lines = [];
    const missing = [];
    for (const job of jobs || []) {
        // A model-design run prints with the company's plate for that design,
        // not with any of its orders' own plates -- those are for the customer's
        // print, which is a job of its own.
        if (job.modelDesign) {
            const own = companyPlatesFor(job.modelDesign, plates);
            if (own.length === 0) missing.push({ job, so: null });
            for (const plate of own) lines.push({ job, so: null, plate });
            continue;
        }
        const taken = new Set();
        for (const so of job.subOrders || []) {
            const own = platesForSubOrder(so, plates);
            if (own.length === 0) missing.push({ job, so });
            for (const plate of own) {
                if (taken.has(plate.id)) continue;
                taken.add(plate.id);
                lines.push({ job, so, plate });
            }
        }
    }
    // A design short of a plate -- one damaged or discarded and no new one made
    // yet -- is flagged, not filled in: registering a "new" plate for it would
    // start a second set. Its new plate is recorded on /plates.
    const short = setsOf(lines.map((l) => l.plate), plates)
        .filter((set) => set.gaps.length)
        .map((set) => ({ job: lines.find((l) => setKey(l.plate) === set.key).job, set }));
    // A plate with no slot yet sorts after the numbered ones on its rack.
    const slotOrder = (s) => slotNumber(s) ?? Infinity;
    lines.sort((a, b) => norm(a.plate.rack).localeCompare(norm(b.plate.rack))
        || slotOrder(a.plate.slot) - slotOrder(b.plate.slot)
        || num(a.plate.id) - num(b.plate.id));
    return { lines, missing, short };
};

// Which of a job's orders a plate printed, for the plate's order history.
export const ordersServedBy = (job, plate) => (job?.subOrders || [])
    .filter((so) => (job?.modelDesign
        ? companyPlatesFor(job.modelDesign, [plate]).length
        : platesForSubOrder(so, [plate]).length))
    .map((so) => so.id);

// Designs a repeat order might reuse: the customer's own, with a plate still
// kept, and of the kind the order prints with -- a stereo order cannot run on a
// plate, nor a full-colour order on a single-colour plate (user, 5 Nov 2026).
// Designs that fit the new bag come first, then the newest. The app only offers
// these -- a person looks and confirms (user, 1 Nov 2026).
//
// Each candidate is a design: `plate` speaks for it (its first live plate) and
// `plates` are all its live plates, which the order reuses together. `gaps` are
// places whose plate was retired and not yet replaced.
export const repeatCandidates = (subOrder, plates) => plateSets((plates || [])
    .filter((p) => num(p.customer) === num(subOrder?.customer) && norm(p.plateType) === kindOfOrder(subOrder)))
    .filter((set) => set.live.length)
    .map((set) => ({ plate: set.lead, plates: set.live, gaps: set.gaps, fits: plateFits(set.lead, subOrder) }))
    .sort((a, b) => Number(b.fits === true) - Number(a.fits === true)
        || setKey(b.plate) - setKey(a.plate));

// The plate a repeat order should most likely reuse -- one, since an order runs
// on a single plate (user, 5 Nov 2026).
//
//   shortlist  plates made for exactly the order's bag size, and only those:
//              a different size is a different plate (user, 23 Nov 2026: "for
//              different sizes different plates are done")
//   others     the rest, other sizes included, kept for the person who knows
//              better
//   pick       the newest design on the shortlist with no plate expired, or
//              none -- its design id, as Sub_Orders.Reused_Plates names it
export const repeatShortlist = (subOrder, plates, today) => {
    const all = repeatCandidates(subOrder, plates);
    // Width and height as written: 12x14 and 14x12 are different plates (user, 23 Nov 2026).
    const [ba, bb] = [num(subOrder?.bagW), num(subOrder?.bagH)];
    const exact = all.filter(({ plate }) => num(plate.bagW) > 0 && num(plate.bagW) === ba && num(plate.bagH) === bb);
    let shortlist = exact;
    const chosen = new Set(shortlist.map((c) => setKey(c.plate)));
    const newestFirst = (a, b) => num(b.plate.madeOn) - num(a.plate.madeOn) || setKey(b.plate) - setKey(a.plate);
    shortlist = [...shortlist].sort(newestFirst);
    // A design with any plate past its date is not picked for anyone.
    const found = shortlist.find((c) => c.plates.every((p) => !isExpired(p, today)));
    return { shortlist, others: all.filter((c) => !chosen.has(setKey(c.plate))), pick: found ? setKey(found.plate) : null };
};
