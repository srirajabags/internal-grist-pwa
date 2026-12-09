import React, { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Hourglass, Loader2 } from 'lucide-react';
import { waitingSql, waitingOrders, rollsToBringIn } from '../domain/production/waitingForRoll';

const DOC_ID = '8vRFY3UUf4spJroktByH4u';

// Orders the batch planner left out because their roll was not in the godown,
// grouped by the roll they wait for (user, 9 Dec 2026). Shown above the batch
// list so the office sees what to bring in before the next batch is made.
const daysText = (d) => (d == null ? '' : d === 0 ? 'today' : d === 1 ? '1 day' : `${d} days`);
const kgText = (kg) => `${(Math.round(kg * 10) / 10).toLocaleString('en-IN')} kg`;
const qtyText = (o) => (/PIECES/i.test(o.qtyType || '') ? `${Number(o.qty || 0).toLocaleString('en-IN')} pcs` : `${o.qty} kg`);

const WaitingForRollBox = ({ getHeaders, getUrl, reloadKey }) => {
    const [orders, setOrders] = useState(null);
    const [error, setError] = useState(null);
    const [open, setOpen] = useState(false);
    const [openRoll, setOpenRoll] = useState(null);

    useEffect(() => {
        let live = true;
        (async () => {
            try {
                const headers = await getHeaders();
                const res = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
                    method: 'POST',
                    headers: { ...headers, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ sql: waitingSql(), args: [] })
                });
                if (!res.ok) throw new Error(`Could not read the waiting orders (${res.status}).`);
                const rows = ((await res.json()).records || []).map((r) => r.fields);
                if (live) { setOrders(waitingOrders(rows)); setError(null); }
            } catch (err) {
                if (live) setError(err.message || String(err));
            }
        })();
        return () => { live = false; };
    }, [getHeaders, getUrl, reloadKey]);

    const rolls = useMemo(() => {
        const list = rollsToBringIn(orders || []);
        // The longest wait first: that is the roll holding a shop up the most.
        return list.sort((a, b) => b.oldest - a.oldest || b.orders - a.orders || b.kg - a.kg);
    }, [orders]);

    if (error) return <p className="mb-3 text-xs text-red-600">{error}</p>;
    if (orders == null) {
        return (
            <div className="mb-3 flex items-center gap-2 text-xs text-slate-400"><Loader2 size={14} className="animate-spin" /> Checking orders waiting for roll…</div>
        );
    }
    if (orders.length === 0) return null;

    const oldest = Math.max(...orders.map((o) => o.days ?? 0));
    const ordersFor = (key) => orders.filter((o) => o.needs.some((n) => n.roll.key === key));

    return (
        <div className="mb-3">
            <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
                className="w-full text-left rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-3 flex items-center gap-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500">
                <span className="text-2xl font-bold text-amber-700 tabular-nums leading-none">{orders.length}</span>
                <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-slate-800">Orders waiting for roll</span>
                    <span className="block text-xs text-slate-500">
                        {rolls.length} roll{rolls.length === 1 ? '' : 's'} to bring in · oldest waiting {daysText(oldest)}
                    </span>
                </span>
                <ChevronRight size={20} className={`text-amber-700 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
            </button>

            {open && (
                <div className="mt-2 rounded-xl border border-slate-200 bg-white overflow-hidden divide-y divide-slate-100">
                    <p className="px-3.5 py-2 text-[11px] text-slate-500">
                        Left out of a batch because this roll was not in the rolls godown. Tap a roll to see the shops waiting for it.
                    </p>
                    {rolls.map((r) => {
                        const isOpen = openRoll === r.key;
                        return (
                            <div key={r.key}>
                                <button type="button" onClick={() => setOpenRoll(isOpen ? null : r.key)} aria-expanded={isOpen}
                                    className="w-full text-left px-3.5 py-2.5 flex items-start gap-2 active:bg-slate-50">
                                    <ChevronRight size={15} className={`mt-0.5 shrink-0 text-slate-400 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                                    <span className="min-w-0 flex-1">
                                        <span className="block text-sm font-semibold text-slate-800 break-words">{r.label}</span>
                                        <span className="block text-xs text-slate-500 tabular-nums">
                                            {r.orders} order{r.orders === 1 ? '' : 's'} · about {kgText(r.kg)}
                                        </span>
                                    </span>
                                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${r.oldest >= 7 ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-800'}`}>
                                        <Hourglass size={10} className="inline -mt-0.5 mr-0.5" />{daysText(r.oldest)}
                                    </span>
                                </button>
                                {isOpen && (
                                    <div className="pl-9 pr-3.5 pb-2.5 space-y-2">
                                        {ordersFor(r.key).map((o) => {
                                            const need = o.needs.find((n) => n.roll.key === r.key);
                                            return (
                                                <div key={o.id} className="text-[13px] leading-snug">
                                                    <div className="flex items-baseline justify-between gap-2">
                                                        <span className="font-medium text-slate-800 min-w-0 break-words">{o.shop}</span>
                                                        <span className="shrink-0 text-[11px] text-slate-500 tabular-nums">{daysText(o.days)}</span>
                                                    </div>
                                                    <div className="text-xs text-slate-500">
                                                        {[o.bag, qtyText(o), need ? `${need.makes}, ${kgText(need.kg)} of roll` : null, o.orderId].filter(Boolean).join(' · ')}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

export default WaitingForRollBox;
