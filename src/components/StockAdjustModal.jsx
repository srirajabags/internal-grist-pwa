import React, { useState, useEffect } from 'react';
import { X, Loader2, AlertCircle, Plus, Minus, Clock, ClipboardList } from 'lucide-react';
import Button from './Button';
import { ItemVisual } from './itemVisuals';
import { typeName } from '../domain/inventory/itemForms';
import { attrText, countUnitFor, primaryUnitFor, booksBothUnits, kgPerPiece, pairedKg } from '../domain/inventory/txnDisplay';
import { ROLL_ACTIVITY_SQL, summariseRollActivity, reduceCheck, whenText } from '../domain/inventory/rollGuard';

const DOC_ID = '8vRFY3UUf4spJroktByH4u';
const TXN_TABLE = 'Inventory_Transactions';

const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);
const fmtKg = (v) => num(v).toFixed(2);

// Book stock in or out against one physical item. Everything but the weight comes
// from the row, so there is nothing to mistype: the item, its godown and the
// direction are fixed by where the operator clicked.
//
// Incharge_Ack is deliberately left unset, so the transaction does not count
// towards stock until the incharge signs it off in the acknowledgement queue --
// the same path every other movement the app books goes through.
const StockAdjustModal = ({ row, mode: initialMode, available, availableCount = 0, availableDerived = false, onClose, onSaved, getHeaders, getUrl, allowModeSwitch = false, fromScan = false }) => {
    // Opened from a row's + / - the direction is already decided; opened from a
    // scan there is nothing to decide it, so the operator picks here.
    // A scan says "here is the item", not which way its stock moves, so counted
    // items start on Recount there. Pressing + or - has already said which way, so
    // that choice is honoured -- Recount is still one click away.
    const isCounted = !/ROLL/i.test(String(row.itype || ''));
    const [mode, setMode] = useState(fromScan && isCounted ? 'RECOUNT' : (initialMode || 'ADD'));
    const [qty, setQty] = useState('');
    // Start in the unit the godown actually books this form in -- bags and rolls
    // are weighed, sheets and patty and handles are counted -- with the other unit
    // a click away for anything but a roll.
    const isRoll = !isCounted;
    const countUnit = countUnitFor(row.itype, row.name);
    const [unit, setUnit] = useState(() => primaryUnitFor(row.itype, row.name));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(null);
    // Pressing box bags are booked in bags and kg on the same entry. The kg is
    // filled in from the item's own grams per bag; whoever weighs the bags can
    // overwrite it, and a blank stays blank until they do.
    const bothUnits = !isRoll && booksBothUnits(row.itype, row.name);
    const perBag = bothUnits ? kgPerPiece(available, availableCount) : null;
    const [kgOverride, setKgOverride] = useState('');

    // A roll only ever gets lighter. Its opening weight is the ceiling: what goes
    // back can only be what was taken out, and booking more would invent fabric
    // that never existed -- which then shows up as a negative leftover when the
    // job that borrowed it is completed.
    const [openingKg, setOpeningKg] = useState(null);
    useEffect(() => {
        if (!isRoll || !num(row.item_ref)) return;
        (async () => {
            try {
                const headers = await getHeaders();
                const res = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
                    method: 'POST',
                    headers: { ...headers, 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        sql: `SELECT ROUND(SUM(t.Weight_Kg_), 3) AS kg FROM ${TXN_TABLE} t
                              WHERE t.Item_ID = ? AND UPPER(TRIM(t.Transaction_Type)) = 'NEW STOCK'`,
                        args: [num(row.item_ref)]
                    })
                });
                if (!res.ok) return;
                const data = await res.json();
                const kg = num(data.records?.[0]?.fields?.kg);
                if (kg > 0) setOpeningKg(kg);
            } catch {
                // No ceiling known: the save still refuses anything obviously wrong.
            }
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [row.item_ref, isRoll]);

    // What has already happened to this roll, read fresh: the acknowledged
    // balance, the entries still waiting for the incharge, and the production jobs
    // that took it. Stock only moves once an entry is acknowledged, so without
    // this a roll reduced an hour ago still looks full and gets reduced again.
    // null while loading; { failed: true } if it could not be read.
    const [activity, setActivity] = useState(null);
    // A roll a production job already took is reduced by hand only for a
    // separate use, and the operator says so.
    const [separateUse, setSeparateUse] = useState(false);
    const loadActivity = async () => {
        const headers = await getHeaders();
        const res = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ sql: ROLL_ACTIVITY_SQL, args: [num(row.item_ref), row.location] })
        });
        if (!res.ok) throw new Error(`Could not read this roll's entries (${res.status})`);
        return summariseRollActivity(((await res.json()).records || []).map((r) => r.fields));
    };
    useEffect(() => {
        if (!isRoll || !num(row.item_ref)) return;
        loadActivity().then(setActivity).catch(() => setActivity({ failed: true }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [row.item_ref, row.location, isRoll]);
    const rollChecked = isRoll && num(row.item_ref) > 0;
    const activityReady = !rollChecked || activity != null;
    const pending = activity?.pending || [];
    const jobIssues = activity?.jobIssues || [];

    const recount = mode === 'RECOUNT';
    const byCount = unit === 'count';
    const entered = num(qty);
    // The running total shown alongside only makes sense against the same unit.
    const base = byCount ? num(availableCount) : num(available);
    // A recount states what is actually on the shelf; the difference against the
    // book balance decides whether that is an ADD or a LESS, so the operator never
    // has to work out the direction (or the sign) themselves.
    const delta = recount ? entered - base : 0;
    const effectiveMode = recount ? (delta >= 0 ? 'ADD' : 'LESS') : mode;
    const isAdd = effectiveMode === 'ADD';
    const weight = recount ? Math.abs(delta) : entered;
    const after = recount ? entered : (isAdd ? base + weight : base - weight);
    // Booking a roll above its opening weight is refused; there is no such fabric.
    const headroom = openingKg == null ? null : Math.max(openingKg - num(available), 0);
    const overOpening = isRoll && isAdd && openingKg != null && after > openingKg + 1e-6;
    // A roll cannot be reduced past what is left on it once the entries already
    // waiting for acknowledgement go through.
    const ackedKg = activity && !activity.failed ? activity.ackedKg : num(available);
    const rollCheck = rollChecked && !isAdd ? reduceCheck({ ackedKg, pending, weight }) : null;
    const overRoll = !!rollCheck?.over;
    const needsSeparateUse = rollChecked && !isAdd && jobIssues.length > 0;
    const valid = weight > 0 && (!recount || entered >= 0) && !saving && !overOpening
        && activityReady && !overRoll && (!needsSeparateUse || separateUse);
    const shownAfter = rollCheck ? rollCheck.left : after;
    // The kg booked beside the bags: what was typed, else the bags at the item's
    // own weight per bag. Rounded to 10 g, as the godown scale reads.
    const autoKg = bothUnits ? pairedKg({ count: weight, typedKg: '', perPiece: perBag }) : null;
    const bagsKg = bothUnits ? pairedKg({ count: weight, typedKg: kgOverride, perPiece: perBag }) : null;
    const kgMissing = bothUnits && weight > 0 && bagsKg == null;
    const bothValid = valid && !kgMissing;

    const submit = async () => {
        if (kgMissing) {
            setError('Enter the weight of these bags too. Pressing box bags are booked in bags and kg together.');
            return;
        }
        if (overOpening) {
            setError(`This roll opened at ${fmtKg(openingKg)} kg. Booking ${fmtKg(weight)} kg would put it at `
                + `${fmtKg(after)} kg — a roll cannot gain weight. At most ${fmtKg(headroom)} kg can go back on.`);
            return;
        }
        setSaving(true);
        setError(null);
        try {
            // Checked again against Grist as it is now, not as it was when this
            // screen opened: someone else may have booked the roll meanwhile.
            if (rollChecked && !isAdd) {
                const fresh = await loadActivity();
                const again = reduceCheck({ ackedKg: fresh.ackedKg, pending: fresh.pending, weight });
                if (again.over) {
                    setActivity(fresh);
                    throw new Error(`Only ${fmtKg(again.maxKg)} kg is left on this roll, counting entries still waiting `
                        + 'for acknowledgement. Nothing was saved.');
                }
            }
            const headers = await getHeaders();
            const res = await fetch(getUrl(`/api/docs/${DOC_ID}/tables/${TXN_TABLE}/records`), {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    records: [{
                        fields: {
                            // Item_Code is a formula off Item_ID, so only the
                            // physical item is set here.
                            Item_ID: num(row.item_ref),
                            Transaction_Type: effectiveMode,
                            // Count_Change_Bundle_ and Weight_Change_Kg_ are
                            // formulas, so the magnitude goes to the plain column.
                            ...(bothUnits
                                ? { Count_Bundles_: weight, Weight_Kg_: bagsKg }
                                : byCount ? { Count_Bundles_: weight } : { Weight_Kg_: weight }),
                            Location: row.location,
                            Transaction_Time: Date.now() / 1000
                        }
                    }]
                })
            });
            if (!res.ok) {
                const text = await res.text().catch(() => '');
                throw new Error(`Could not save: ${res.statusText}${text ? ` - ${text}` : ''}`);
            }
            onSaved?.();
        } catch (err) {
            setError(err.message || String(err));
            setSaving(false);
        }
    };

    const attrs = attrText(row);

    return (
        <div className="fixed inset-0 bg-black/50 flex items-end sm:items-center justify-center z-50 sm:p-4" onClick={onClose}>
            <div className="bg-white w-full sm:max-w-sm sm:rounded-2xl shadow-xl" onClick={(e) => e.stopPropagation()}>
                <div className="border-b border-slate-200 px-4 py-3 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${recount
                            ? 'bg-sky-100 text-sky-700'
                            : isAdd ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}`}>
                            {recount ? <ClipboardList size={18} /> : isAdd ? <Plus size={18} /> : <Minus size={18} />}
                        </span>
                        <div className="min-w-0">
                            <h2 className="font-bold text-slate-800 leading-tight">
                                {recount ? 'Recount stock' : isAdd ? 'Add stock' : 'Reduce stock'}
                            </h2>
                            <p className="text-xs text-slate-500 truncate">{row.iid || `Item #${row.item_ref}`}</p>
                        </div>
                    </div>
                    <button onClick={onClose} className="text-slate-400 hover:text-slate-700 p-1 shrink-0"><X size={20} /></button>
                </div>

                <div className="p-4 space-y-3">
                    {(allowModeSwitch || !isRoll) && (
                        <div className={`grid gap-2 ${isRoll ? 'grid-cols-2' : 'grid-cols-3'}`}>
                            {(isRoll ? ['ADD', 'LESS'] : ['ADD', 'LESS', 'RECOUNT']).map((m) => {
                                const on = mode === m;
                                const tone = m === 'ADD'
                                    ? 'bg-emerald-600 text-white border-emerald-600'
                                    : m === 'LESS'
                                        ? 'bg-rose-600 text-white border-rose-600'
                                        : 'bg-sky-600 text-white border-sky-600';
                                const Icon = m === 'ADD' ? Plus : m === 'LESS' ? Minus : ClipboardList;
                                return (
                                    <button
                                        key={m}
                                        type="button"
                                        onClick={() => { setMode(m); setQty(''); setKgOverride(''); }}
                                        className={`inline-flex items-center justify-center gap-1.5 py-2 rounded-xl border text-sm font-semibold transition-colors ${on
                                            ? tone
                                            : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'}`}
                                    >
                                        <Icon size={15} />
                                        {m === 'ADD' ? 'Add' : m === 'LESS' ? 'Reduce' : 'Recount'}
                                    </button>
                                );
                            })}
                        </div>
                    )}

                    <div className="flex items-center gap-3 bg-slate-50 rounded-xl p-2.5">
                        <div className="w-11 shrink-0">
                            <ItemVisual colour={row.col} type={row.itype} name={row.name} size="sm" />
                        </div>
                        <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-800 truncate">{typeName(row.mat, row.itype, row.name)}</p>
                            <p className="text-[11px] text-slate-500 truncate">{attrs || '—'}</p>
                            <p className="text-[11px] text-slate-400">
                                {row.location} · {availableDerived ? '≈ ' : ''}{fmtKg(available)} kg
                                {num(availableCount) > 0 ? ` · ${num(availableCount)} ${countUnit}` : ''} available
                            </p>
                        </div>
                    </div>

                    {error && (
                        <div className="p-3 bg-red-50 text-red-700 rounded-lg border border-red-100 flex gap-2 items-start">
                            <AlertCircle size={18} className="mt-0.5 shrink-0" />
                            <p className="text-sm break-words">{error}</p>
                        </div>
                    )}

                    {!isRoll && !bothUnits && (
                        <div className="grid grid-cols-2 gap-2">
                            {[['count', countUnit], ['kg', 'kg']].map(([key, label]) => (
                                <button
                                    key={key}
                                    type="button"
                                    onClick={() => setUnit(key)}
                                    className={`py-1.5 rounded-lg border text-xs font-semibold capitalize transition-colors ${unit === key
                                        ? 'bg-slate-800 text-white border-slate-800'
                                        : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'}`}
                                >
                                    Book in {label}
                                </button>
                            ))}
                        </div>
                    )}

                    <label className="block">
                        <span className="block text-[11px] text-slate-500 mb-1">
                            {recount
                                ? `Counted total${byCount ? ` (${countUnit})` : ' (kg)'}`
                                : `${byCount ? `${countUnit} to ` : 'Weight to '}${isAdd ? 'add' : 'remove'}${byCount ? '' : ' (kg)'}`}
                        </span>
                        <input
                            type="number" inputMode="decimal" step="0.01" min="0"
                            value={qty} onChange={(e) => { setQty(e.target.value); setKgOverride(''); }} autoFocus
                            onKeyDown={(e) => { if (e.key === 'Enter' && bothValid) submit(); }}
                            className={`w-full px-3 py-2.5 text-lg font-semibold border rounded-lg outline-none focus:ring-2 ${isAdd
                                ? 'border-emerald-300 focus:ring-emerald-500'
                                : 'border-rose-300 focus:ring-rose-500'}`}
                        />
                    </label>

                    {bothUnits && (
                        <label className="block">
                            <span className="block text-[11px] text-slate-500 mb-1">
                                Weight of these bags (kg)
                                {perBag != null && <span className="text-slate-400"> · filled at {Math.round(perBag * 10000) / 10} g a bag, change it if weighed</span>}
                            </span>
                            <input
                                type="number" inputMode="decimal" step="0.01" min="0"
                                value={kgOverride !== '' ? kgOverride : (autoKg ?? '')}
                                placeholder={perBag == null ? 'Weigh the bags' : ''}
                                onChange={(e) => setKgOverride(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter' && bothValid) submit(); }}
                                className="w-full px-3 py-2 font-semibold border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-slate-400"
                            />
                        </label>
                    )}

                    {recount && qty !== '' && (
                        <p className="text-xs text-slate-600">
                            {delta === 0
                                ? 'Matches the book balance — nothing to book.'
                                : (
                                    <>
                                        Book balance {byCount ? `${Math.round(base)} ${countUnit}` : `${fmtKg(base)} kg`} →
                                        counted {byCount ? `${Math.round(entered)} ${countUnit}` : `${fmtKg(entered)} kg`}:
                                        {' '}
                                        <span className={`font-semibold ${delta > 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                                            {delta > 0 ? 'ADD' : 'LESS'} {byCount ? `${Math.round(Math.abs(delta))} ${countUnit}` : `${fmtKg(Math.abs(delta))} kg`}
                                        </span>
                                    </>
                                )}
                        </p>
                    )}

                    {!recount && weight > 0 && (
                        <p className="text-xs text-slate-500">
                            Stock after this{rollCheck && pending.length > 0 ? ' and the entries waiting' : ''}: <span className={`font-semibold ${shownAfter < -0.001 ? 'text-red-600' : 'text-slate-800'}`}>
                                {byCount ? `${Math.round(shownAfter)} ${countUnit}` : `${fmtKg(shownAfter)} kg`}
                            </span>
                            {bothUnits && bagsKg != null && (
                                <span className="text-slate-500"> · {fmtKg(isAdd ? num(available) + bagsKg : num(available) - bagsKg)} kg</span>
                            )}
                            {shownAfter < -0.001 && <span className="text-red-600"> — more than is on hand</span>}
                        </p>
                    )}

                    {rollChecked && pending.length > 0 && (
                        <div className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2">
                            <p className="font-semibold flex items-center gap-1.5"><Clock size={12} className="shrink-0" />
                                Already booked, waiting for acknowledgement:</p>
                            <ul className="mt-1 space-y-0.5">
                                {pending.slice(-4).map((p) => (
                                    <li key={p.id}>
                                        {p.who || 'Someone'} · {num(p.wkg) < 0 ? 'reduced' : 'added'} {fmtKg(Math.abs(num(p.wkg)))} kg
                                        {whenText(p.ts) ? ` · ${whenText(p.ts)}` : ''}
                                        {num(p.jobId) > 0 ? ` · ${p.jobName || `job #${num(p.jobId)}`}` : ''}
                                    </li>
                                ))}
                            </ul>
                            {pending.length > 4 && <p className="mt-0.5">and {pending.length - 4} more.</p>}
                        </div>
                    )}

                    {overRoll && (
                        <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-2.5 py-2 flex items-start gap-1.5">
                            <AlertCircle size={14} className="mt-px shrink-0" />
                            <span>
                                Only <span className="font-semibold">{fmtKg(rollCheck.maxKg)} kg</span> is left on this roll
                                {pending.length > 0 ? ' once the entries above are acknowledged' : ''}. A roll cannot go
                                below zero — if it was already reduced, do not book it again.
                            </span>
                        </p>
                    )}

                    {needsSeparateUse && !overRoll && (
                        <div className="text-xs text-indigo-900 bg-indigo-50 border border-indigo-200 rounded-lg px-2.5 py-2 space-y-1.5">
                            <p>
                                This roll was issued to {jobIssues.slice(-3).map((j) => `${j.jobName || `job #${num(j.jobId)}`}`
                                    + `${whenText(j.ts) ? ` on ${whenText(j.ts)}` : ''} (${fmtKg(Math.abs(num(j.wkg)))} kg)`).join(', ')}.
                                The job already booked it out — reduce it again only for a separate use.
                            </p>
                            <label className="flex items-center gap-2 font-semibold">
                                <input type="checkbox" checked={separateUse} onChange={(e) => setSeparateUse(e.target.checked)}
                                    className="w-4 h-4 accent-indigo-600" />
                                This is a separate use, not the job's
                            </label>
                        </div>
                    )}

                    {rollChecked && activity?.failed && (
                        <p className="text-[11px] text-slate-500">
                            Could not read this roll's earlier entries; checked against the stock shown instead.
                        </p>
                    )}

                    {overOpening && (
                        <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-2.5 py-2 flex items-start gap-1.5">
                            <AlertCircle size={14} className="mt-px shrink-0" />
                            <span>
                                This roll opened at <span className="font-semibold">{fmtKg(openingKg)} kg</span> and a roll
                                cannot gain weight. At most <span className="font-semibold">{fmtKg(headroom)} kg</span> can
                                go back on it.
                            </span>
                        </p>
                    )}

                    {isRoll && isAdd && !overOpening && headroom != null && weight > 0 && (
                        <p className="text-[11px] text-slate-400">
                            Opened at {fmtKg(openingKg)} kg · {fmtKg(headroom)} kg can go back on.
                        </p>
                    )}

                    <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 flex items-start gap-1.5">
                        <Clock size={12} className="mt-0.5 shrink-0" />
                        Waits for the incharge to acknowledge it before it counts towards stock.
                    </p>
                </div>

                <div className="border-t border-slate-200 px-4 py-3 flex gap-2 justify-end">
                    <Button variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
                    <Button
                        variant="primary"
                        className={isAdd ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'}
                        onClick={submit}
                        disabled={!bothValid}
                        icon={saving ? Loader2 : isAdd ? Plus : Minus}
                    >
                        {saving ? 'Saving…' : recount ? (delta > 0 ? 'Book the increase' : delta < 0 ? 'Book the shortfall' : 'No change') : isAdd ? 'Add' : 'Reduce'}
                    </Button>
                </div>
            </div>
        </div>
    );
};

export default StockAdjustModal;
