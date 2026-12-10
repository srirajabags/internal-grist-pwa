// Shared formatting for Inventory_Transactions rows, used by the history modal
// and the acknowledgement queue. Pure helpers only — no components — so both can
// import without upsetting fast refresh.
import { itemForm } from './itemForms';

export const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);
export const fmtKg = (v) => num(v).toFixed(2);
export const truthy = (v) => v === true || v === 1 || v === '1' || v === 'true';

// Sheets are booked one at a time; patty and handles in bundles.
export const SHEET_FORMS = new Set(['sheet', 'bottompattysheet', 'modelsheet']);

// Forms booked in bags AND kg on every entry. Pressing box bags are sold by the
// piece, so the bag count is what matters, but the rest of the godown reasons in
// kg. Their weight cannot be worked out from width x height x GSM either (the
// gussets make a 16x16 110 GSM box bag about 63 g, not 36 g), so both figures are
// written each time and neither is derived from the other's geometry.
export const BOTH_UNIT_FORMS = new Set(['pressingboxbag']);
export const booksBothUnits = (type, name) => BOTH_UNIT_FORMS.has(itemForm(type, name));

export const countUnitFor = (type, name) => {
    const form = itemForm(type, name);
    if (SHEET_FORMS.has(form)) return 'sheets';
    if (BOTH_UNIT_FORMS.has(form)) return 'bags';
    return 'bundles';
};

// How the godown actually books each form, from what the transactions show: rolls
// and finished bags are weighed (ROLL 608/608 by kg, DCUT BAG 292 of 294, HANDLE
// BAG 101/101), while sheets, patty and handles are counted (SIDEPATTY 490,
// SHEET 191, MODEL NUMBER SHEET 132, BOTTOMPATTY SHEET 71, all by count). Forms
// with no history follow their family: a bag is weighed, a handle is counted.
// Pressing box bags lead with their bag count: they are sold by the piece.
const WEIGHED_FORMS = new Set(['roll', 'dcut', 'ucut', 'wcut', 'handlebag', 'box']);
export const primaryUnitFor = (type, name) => (WEIGHED_FORMS.has(itemForm(type, name)) ? 'kg' : 'count');

// Grams per bag from an item's own balance, for turning a bag count into kg on an
// entry. null when there is no balance to learn it from.
export const kgPerPiece = (kg, count) => (num(kg) > 0 && num(count) > 0 ? num(kg) / num(count) : null);

// The kg written beside a bag count. A weight typed in wins (the bags were put on
// the scale); otherwise the bags at the item's own weight per bag, rounded to
// 10 g as the godown scale reads. null when neither is known, and the entry must
// then wait for someone to weigh the bags.
export const pairedKg = ({ count, typedKg, perPiece }) => {
    if (typedKg !== '' && typedKg != null) return num(typedKg) > 0 ? num(typedKg) : null;
    if (perPiece == null || !(num(count) > 0)) return null;
    return Math.round(num(count) * perPiece * 100) / 100;
};

export const PIECES_PER_BUNDLE = {
    sidepatty: 50, bottompatty: 50,
    manualhandle: 100, readymadehandle: 100, pressinghandle: 100
};

// One sheet/piece (kg) = W(in) * H(in) * GSM / (1550 * 1000), since 1550 in² = 1 m².
const PIECE_TO_KG_DIVISOR = 1550 * 1000;
export const pieceKg = ({ w, h, gsm }) => {
    const W = num(w), H = num(h), G = num(gsm);
    return (W && H && G) ? (W * H * G) / PIECE_TO_KG_DIVISOR : 0;   // 0 -> geometry missing
};

// kg implied by a counted quantity: sheets are a sheet count, patty and handles a
// bundle count. 0 when the geometry to convert is missing. Godown stock is often
// booked only as a count, so anything reasoning in kg has to come through here or
// it will read that stock as nothing at all.
export const countToKg = ({ w, h, gsm, type, name, count }) => {
    const per = pieceKg({ w, h, gsm });
    if (!per) return 0;
    const form = itemForm(type, name);
    if (SHEET_FORMS.has(form)) return num(count) * per;
    const ppb = PIECES_PER_BUNDLE[form];
    return ppb ? num(count) * ppb * per : 0;
};

// Transaction_Time is a DateTime stored as epoch seconds.
export const dayKey = (ts) => {
    const d = new Date(num(ts) * 1000);
    return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};

// A transaction moves weight, a count, or both — show whichever it recorded.
export const changeText = (t, countUnit) => {
    const parts = [];
    if (num(t.wkg)) parts.push(`${num(t.wkg) > 0 ? '+' : '−'}${fmtKg(Math.abs(num(t.wkg)))} kg`);
    if (num(t.cbund)) parts.push(`${num(t.cbund) > 0 ? '+' : '−'}${Math.abs(num(t.cbund))} ${countUnit}`);
    return parts.join(' · ') || '—';
};

export const isOutward = (t) => num(t.wkg) < 0 || num(t.cbund) < 0;

// Colour per transaction type: stock arriving, stock leaving, stock first booked.
export const TYPE_TONE = {
    'ADD': { dot: 'bg-emerald-500', text: 'text-emerald-700', ring: 'ring-emerald-200 bg-emerald-50' },
    'NEW STOCK': { dot: 'bg-sky-500', text: 'text-sky-700', ring: 'ring-sky-200 bg-sky-50' },
    'LESS': { dot: 'bg-rose-500', text: 'text-rose-700', ring: 'ring-rose-200 bg-rose-50' }
};
export const toneFor = (type) => TYPE_TONE[String(type || '').toUpperCase()] || TYPE_TONE.ADD;

// Size as the item actually is: sheets and bags have a width and a height, rolls
// only a width. Showing the width alone turned a 12x17 sheet into `12"`.
export const sizeText = (r) => {
    const w = String(r?.w ?? '').trim();
    const h = String(r?.h ?? '').trim();
    if (w && h) return `${w}" × ${h}"`;
    return w ? `${w}"` : h ? `${h}"` : '';
};

export const attrText = (r) =>
    [r?.mat, r?.col, r?.gsm && `${r.gsm} GSM`, sizeText(r)].filter(Boolean).join(' · ') || '—';
