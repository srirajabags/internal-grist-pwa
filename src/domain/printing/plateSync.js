// Keeping the plate register up with the orders (25 Nov 2026).
//
// The register was built from the sub-orders once (5 Nov; plateRegister.js),
// and new plates were meant to come in when first picked for a printing batch.
// The floor does not use the printing-jobs page yet, so from 6 Nov nothing came
// in: T. Devayya Cloth Stores' NEW plate (order 115783) was the case that
// showed it. This adds what the register is missing, by the same rules as the
// build, without touching anything already in it:
//
//   - NEW or CHANGE order: a new design, filed in the shop's slot for its kind
//     (the rack code in the shop name, else the city's rack with no slot).
//   - OLD order: joins the shop's design of its kind made for exactly its bag
//     size, the latest used if there are two (a plate a person named on the
//     order, Reused_Plates, wins over the guess).
//   - OLD order with no such design: fills a numbered slot that has no order on
//     record, if the shop has one of that kind -- that is most likely the plate
//     on the rack -- else starts a design older than the records.
//   - OLD order whose old plate was not found (Old_Plate_Available NO): the
//     plate was made again, so the design's making order moves to it.
//
// Only orders that reached the factory, not cancelled, of a kind that is kept
// (plastic and BOPP plates are thrown away), and not already on a design.

import { parseRackCodes } from './rackCodes.js';
import { isReusable, isRetired, kindOfOrder, rackFor } from './printingPlates.js';
import { REACHED_FACTORY, rowFrom } from './plateRegister.js';
import { designNo } from './plateSets.js';

const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);
const norm = (v) => String(v ?? '').trim().toUpperCase();
const ids = (v) => (Array.isArray(v) ? v.filter((x) => x !== 'L') : []).map(num).filter(Boolean);
const byDate = (a, b) => num(a.orderDate) - num(b.orderDate) || num(a.id) - num(b.id);
const sameSize = (a, b) => a[0] > 0 && a[0] === b[0] && a[1] === b[1];

// Whether an order belongs in the register at all.
export const registrable = (o) => norm(o.status) === REACHED_FACTORY && !o.cancelled
    && Boolean(kindOfOrder(o)) && isReusable({ material: o.material, plateType: kindOfOrder(o) });

// `designs`: the register as it stands, [{ id, customer, kind, bagW, bagH,
//   sourceSubOrder, orders: [sub-order ids], lastUsedOn }].
// `orders`: sub-orders with a plate, as plateRegister reads them, plus
//   customer, shop, city and reusedPlates (design ids).
// Returns { adds: register rows to add, updates: [{ id, fields, why }], pending }.
export const syncPlan = ({ designs, orders, notes = 'Added from Sub_Orders' }) => {
    const known = new Set();
    for (const d of designs) {
        if (d.sourceSubOrder) known.add(num(d.sourceSubOrder));
        for (const id of d.orders || []) known.add(num(id));
    }
    const pending = orders.filter((o) => registrable(o) && !known.has(num(o.id))).sort(byDate);

    // Working copies, per customer and kind; a new design joins them so a later
    // repeat in the same run finds it.
    const live = designs.map((d) => ({
        id: d.id, customer: num(d.customer), kind: d.kind, size: [num(d.bagW), num(d.bagH)],
        placeholder: !d.sourceSubOrder && !(d.orders || []).length,
        orders: [], madeBy: null, lastUsedOn: num(d.lastUsedOn), existing: d
    }));
    const mine = (customer, kind) => live.filter((d) => d.customer === num(customer) && d.kind === kind);

    for (const o of pending) {
        const kind = kindOfOrder(o);
        const size = [num(o.bagW), num(o.bagH)];
        const remade = norm(o.oldPlateAvailable) === 'NO';
        const designsOfShop = mine(o.customer, kind);
        const join = (d, made) => {
            d.orders.push(o);
            d.lastUsedOn = Math.max(d.lastUsedOn, num(o.orderDate));
            if (made) d.madeBy = o;
        };

        if (norm(o.designVersion) !== 'OLD') {
            live.push({ customer: num(o.customer), kind, size, orders: [o], madeBy: o, lastUsedOn: num(o.orderDate), fresh: true, order: o });
            continue;
        }
        const named = ids(o.reusedPlates).map((id) => designsOfShop.find((d) => d.id === id)).find(Boolean);
        const match = named || designsOfShop
            .filter((d) => !d.placeholder && sameSize(d.size, size))
            .sort((a, b) => b.lastUsedOn - a.lastUsedOn)[0];
        if (match) { join(match, remade); continue; }
        const slot = designsOfShop.find((d) => d.placeholder && !d.orders.length);
        if (slot) { slot.size = size; slot.placeholder = false; slot.filled = true; join(slot, remade); continue; }
        live.push({ customer: num(o.customer), kind, size, orders: [o], madeBy: remade ? o : null, lastUsedOn: num(o.orderDate), fresh: true, order: o });
    }

    const adds = [];
    const updates = [];
    for (const d of live) {
        if (d.fresh) {
            const o = d.order;
            const code = parseRackCodes(o.shop).find((c) => c.kind === d.kind);
            const design = { size: d.size, madeBy: d.madeBy, madeOn: d.madeBy?.orderDate || null, orders: d.orders };
            const why = [
                code ? `Slot from the shop name (${code.code})` : 'No slot for this kind in the shop name',
                design.madeOn ? null : 'made before Oct 2025 records'
            ].filter(Boolean).join('; ');
            adds.push(rowFrom({
                customer: num(o.customer), kind: d.kind, design,
                rack: code?.rack || rackFor(o.city), slot: code?.slot || null,
                notes: `${notes}; ${why}`
            }));
            continue;
        }
        if (!d.orders.length) continue;
        const before = d.existing;
        const fields = {
            Orders: ['L', ...ids(['L', ...(before.orders || [])]), ...d.orders.map((o) => num(o.id))],
            Last_Used_On: d.lastUsedOn || null
        };
        let why = `repeat order${d.orders.length > 1 ? 's' : ''} ${d.orders.map((o) => o.id).join(', ')}`;
        if (d.filled) {
            // The slot's plate now has a design: its size and facts come from
            // the order (the Source_Sub_Order triggers), made before the records
            // unless this order had it made again.
            Object.assign(fields, {
                Source_Sub_Order: num((d.madeBy || d.orders[0]).id),
                Bag_Width: d.size[0] || null, Bag_Height: d.size[1] || null,
                Made_On: d.madeBy ? num(d.madeBy.orderDate) || null : null
            });
            why = `numbered slot filled by ${why}`;
        } else if (d.madeBy) {
            Object.assign(fields, { Source_Sub_Order: num(d.madeBy.id), Made_On: num(d.madeBy.orderDate) || null });
            why = `${why}; plate made again on ${d.madeBy.id} (old plate not found)`;
        }
        updates.push({ id: d.id, fields, why });
    }
    return { adds, updates, pending };
};

// A design's plate count kept in step with its orders (26 Nov 2026). The office
// corrects an order's plate count in the TIFF checking dashboard after the
// design is made (PL-04868: order 7442 changed to 2 plates); Plate_Count copies
// the order only when the design is made, so the change never arrived. The
// count is the larger of the making order's and the latest order's, at least 1,
// as the register was built (plateRegister.rowFrom).
//
//   more plates   the missing places get a plate, TO BE VERIFIED
//   fewer plates  an extra place's plate goes only if nobody checked it, it has
//                 no picture and nothing replaced it; otherwise the design is
//                 left as it is, for a person (leftAlone)
//
// A plate that replaced a damaged one (Replaces) stands in its place; it is
// never an extra place. Also returns `renumber`, the kept plates' new Plate_No.
// `designs`: [{ id, plateCount, sourceSubOrder, orders }];
// `sides`: [{ id, design, sideNo, status, picture: [ids], replaces }];
// `orders`: [{ id, plateCount, orderDate }].
export const plateCountPlan = ({ designs, sides, orders }) => {
    const orderById = new Map((orders || []).map((o) => [num(o.id), o]));
    const sidesOf = new Map();
    for (const s of sides || []) {
        if (!sidesOf.has(num(s.design))) sidesOf.set(num(s.design), []);
        sidesOf.get(num(s.design)).push(s);
    }
    const counts = [];
    const addSides = [];
    const removeSides = [];
    const leftAlone = [];
    const renumber = [];
    for (const d of designs || []) {
        const source = orderById.get(num(d.sourceSubOrder));
        if (!source) continue;
        const latest = [...new Set([num(d.sourceSubOrder), ...(d.orders || []).map(num)])]
            .map((id) => orderById.get(id)).filter(Boolean).sort(byDate).at(-1);
        const want = Math.max(1, num(source.plateCount), num(latest?.plateCount));
        const have = Math.max(1, num(d.plateCount));
        const own = sidesOf.get(num(d.id)) || [];
        const places = own.filter((s) => !num(s.replaces));
        const at = new Set(places.map((s) => num(s.sideNo)));
        const missing = [];
        for (let k = 1; k <= want; k++) if (!at.has(k)) missing.push(k);
        const extra = places.filter((s) => num(s.sideNo) > want);
        const replaced = new Set(own.map((s) => num(s.replaces)).filter(Boolean));
        const removable = (s) => norm(s.status) === 'TO BE VERIFIED' && !(s.picture || []).length && !replaced.has(num(s.id));
        if (extra.length && !extra.every(removable)) {
            leftAlone.push({ id: num(d.id), have, want, why: 'an extra plate was checked or has its own picture' });
            continue;
        }
        if (want !== have) {
            counts.push({ id: num(d.id), Plate_Count: want });
            // Plate_No is a trigger on the side's own columns: the new count
            // would not reach the plates kept (PL-04868 -> PL-04868-1).
            for (const s of own) {
                if (num(s.sideNo) > want && !num(s.replaces)) continue;
                renumber.push({ id: num(s.id), Plate_No: `${designNo(d.id)}${want > 1 ? `-${num(s.sideNo) || 1}` : ''}${num(s.replaces) ? 'R' : ''}` });
            }
        }
        for (const k of missing) addSides.push({ Design: num(d.id), Side_No: k, Status: 'TO BE VERIFIED' });
        for (const s of extra) removeSides.push(num(s.id));
    }
    return { counts, addSides, removeSides, leftAlone, renumber };
};

// A design's slot kept in step with the rack number in its shop's name (26 Dec
// 2026). A design takes the shop name's number only when it is made; a number
// the office writes into the name later never reached it (R.Vishal: two plates,
// PL-03084 and PL-03085, on rack K with no slot, the shop name saying K 775).
// The user, on the two cases: "lets fix the 1 as above - for both cases":
//
//   no slot yet     the design takes the name's number of its kind (fill)
//   another slot    the name is right, the design moves to its number (move):
//                   "the rack code that lives in the shop name should be
//                   considered correct" (26 Dec 2026). Sumayya Gold Covering:
//                   made at V-110 when the name said V110, renamed A-564 in the
//                   ERP, and the register still sent people to V
//
// A slot that is one of the name's numbers stays. When the name holds two
// numbers of the kind and the design is on neither, nothing is guessed
// (unclear). A name with no number of the kind says nothing: the slot stays.
//
// A retired plate (damaged, discarded) is left alone either way.
export const nameSlotCheck = (design, shopName) => {
    if (isRetired(design)) return null;
    const codes = parseRackCodes(shopName).filter((c) => c.kind === design.kind);
    if (!codes.length) return null;
    const slot = num(design.slot);
    if (slot && codes.some((c) => c.rack === norm(design.rack) && c.slot === slot)) return null;
    if (codes.length > 1) return { unclear: codes };
    return slot ? { move: codes[0] } : { fill: codes[0] };
};

// `designs`: [{ id, customer, kind, rack, slot, status }]; `shopOf`: customer id
// -> shop name. Returns { fills, moves: [{ id, Rack, Slot, code }], unclear:
// [{ id, codes }] }.
export const slotFromNamePlan = ({ designs, shopOf }) => {
    const fills = [];
    const moves = [];
    const unclear = [];
    for (const d of designs || []) {
        const check = nameSlotCheck(d, shopOf.get(num(d.customer)));
        if (!check) continue;
        const to = check.fill || check.move;
        if (to) (check.fill ? fills : moves).push({ id: num(d.id), Rack: to.rack, Slot: to.slot, code: to.code });
        else unclear.push({ id: num(d.id), codes: check.unclear.map((c) => c.code) });
    }
    return { fills, moves, unclear };
};

// Moving a design in the register does not move the plate on the rack, so its
// plates go back to TO BE VERIFIED for someone to look in the new slot (user,
// 26 Dec 2026) -- also those not found, since they were looked for in the old
// one. A plate out with a printing job stays ISSUED: the job still holds it.
// `sides`: [{ id, design, status }].
const RECHECK = ['IN RACK', 'NOT FOUND'];
export const sidesToRecheck = (moves, sides) => {
    const moved = new Set((moves || []).map((m) => num(m.id)));
    return (sides || []).filter((s) => moved.has(num(s.design)) && RECHECK.includes(s.status));
};

// The same check as a line on the plate's card, so the person at the rack and
// the office see it before the night's sync (or, for `unclear`, until the name
// is tidied). `p` is a register row as the app holds it.
export const nameSlotText = (p) => {
    const check = nameSlotCheck({ kind: p.plateType ?? p.kind, rack: p.rack, slot: p.slot, status: p.status }, p.shop);
    if (!check) return '';
    if (check.fill) return `shop name says ${check.fill.code}: slot set tonight`;
    if (check.move) return `shop name says ${check.move.code}: slot changes tonight`;
    return `shop name says ${check.unclear.map((c) => c.code).join(' and ')}: which slot?`;
};
