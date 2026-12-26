import React, { useEffect, useMemo, useState } from 'react';
import { Tag, Loader2, PackageCheck } from 'lucide-react';
import Card from './Card';
import Button from './Button';
import { collectionRows, STATUS, COMPANY_PLATE } from '../domain/printing/printingPlates';
import { designText } from '../domain/printing/plateTable';
import useDesignShots from '../hooks/useDesignShots';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const draftKey = (batch) => `printing-plates-${batch.id}`;
const readDraft = (batch) => {
    try { return JSON.parse(localStorage.getItem(draftKey(batch)) || '[]'); } catch { return []; }
};

// The plates of a batch, a tick for each shop's order. Whoever collects ticks
// what they have in hand; an order left unticked has no plate available, so it
// leaves this batch and is offered again for the next list (user, 26 Dec 2026).
// Ticks are kept on the phone until saved, for a walk round the racks.
const PlatesToCollect = ({ batch, plates, problemsFor, shortFor, canHandle, busy, onCollect, runSql, getHeaders, getUrl }) => {
    const rows = useMemo(() => collectionRows(batch.jobs, plates), [batch, plates]);
    const [ticked, setTicked] = useState(() => new Set(readDraft(batch)));
    const [asking, setAsking] = useState(false);
    const [big, setBig] = useState(null);
    // What the customer approved, to know the plate by its design (user, 26 Dec 2026).
    const { shots } = useDesignShots(rows.filter((r) => r.so).map((r) => r.so.id), runSql, getHeaders, getUrl);
    useEffect(() => {
        try { localStorage.setItem(draftKey(batch), JSON.stringify([...ticked])); } catch { /* not kept */ }
    }, [batch, ticked]);

    const orders = rows.filter((r) => r.so);
    const kept = orders.filter((r) => ticked.has(r.so.id));
    const left = orders.filter((r) => !ticked.has(r.so.id));
    const keptIds = new Set(kept.map((r) => r.so.id));
    const problems = problemsFor(keptIds);
    const short = shortFor(keptIds);
    const all = orders.length > 0 && left.length === 0;
    const change = (next) => { setAsking(false); setTicked(next); };
    const toggle = (id) => {
        const next = new Set(ticked);
        if (next.has(id)) next.delete(id); else next.add(id);
        change(next);
    };
    const collect = async () => {
        if (left.length && !asking) { setAsking(true); return; }
        if (await onCollect(keptIds)) {
            try { localStorage.removeItem(draftKey(batch)); } catch { /* nothing */ }
        }
        setAsking(false);
    };

    return (
        <Card className="p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-slate-800"><Tag size={16} /> Plates to collect</div>
                {canHandle && orders.length > 0 && (
                    <button type="button" onClick={() => change(all ? new Set() : new Set(orders.map((r) => r.so.id)))}
                        className="py-1 text-sm font-semibold text-fuchsia-700 underline">{all ? 'Untick all' : 'Tick all'}</button>
                )}
            </div>
            {canHandle && <p className="text-xs text-slate-500">Tick each shop when its plate is in your hand. Shops left unticked go to the next list.</p>}
            <div className="divide-y divide-slate-100">
                {rows.map(({ key, job, so, plates: own }) => {
                    const lead = own[0];
                    const status = own.find((p) => p.status !== STATUS.IN_RACK)?.status;
                    const on = !so || ticked.has(so.id);
                    return (
                        <div key={key} className={`py-2.5 ${on && canHandle ? 'bg-emerald-50' : ''}`}>
                        <label className="flex items-center gap-3">
                            {canHandle && <input type="checkbox" aria-label={`Collected ${so ? so.shop : 'company plate'}`} checked={on} disabled={!so || Boolean(busy)} onChange={() => toggle(so.id)} className="w-6 h-6 shrink-0 accent-emerald-600" />}
                            <div className="w-16 shrink-0">
                                <div className="text-base font-bold text-rose-700 tabular-nums">{lead ? (lead.rackCode || lead.rack || (lead.plateType === COMPANY_PLATE ? 'Company' : '?')) : 'New'}</div>
                                <div className="text-[11px] text-slate-400 tabular-nums">{lead ? lead.plateNo : 'from vendor'}</div>
                            </div>
                            <div className="min-w-0 flex-1">
                                <div className="text-sm font-semibold text-slate-800 leading-snug">{so ? so.shop : 'Company plate'}</div>
                                <div className="text-xs text-slate-500">
                                    {[so?.orderId, so && `${so.model} ${so.bagW}x${so.bagH}`, job.colours, lead ? designText(lead) : plural(Number(so?.plateCount) || 1, 'plate')].filter(Boolean).join(' · ')}
                                </div>
                            </div>
                            {status && <span className="shrink-0 rounded-md px-2 py-0.5 text-[10px] font-semibold text-amber-700 bg-amber-50 ring-1 ring-amber-200">{status}</span>}
                        </label>
                        {so && (shots.get(so.id) || []).length > 0 && (
                            <div className={`mt-2 flex gap-2 overflow-x-auto ${canHandle ? 'pl-9' : ''}`}>
                                {shots.get(so.id).map((src) => (
                                    <button key={src} type="button" onClick={() => setBig(src)} className="shrink-0">
                                        <img src={src} alt={`Design OK ${so.shop}`} className="h-28 rounded-md border border-slate-200 object-contain bg-white" />
                                    </button>
                                ))}
                            </div>
                        )}
                        </div>
                    );
                })}
            </div>
            {short.map((text) => <p key={text} className="p-2 rounded-lg bg-amber-50 text-amber-800 text-xs">{text}</p>)}
            {problems.map((p) => <p key={p} className="text-xs text-rose-600">{p}</p>)}
            {asking && (
                <div className="p-2 rounded-lg bg-amber-50 text-amber-900 text-sm">
                    <b>{plural(left.length, 'shop')} not ticked</b> will leave this batch and go to the next list: {left.map((r) => `${r.so.shop} (${r.so.orderId})`).join(', ')}.
                </div>
            )}
            {canHandle ? (
                <div className="flex gap-2">
                    {asking && <Button variant="secondary" onClick={() => setAsking(false)}>Back</Button>}
                    <Button className="flex-1" disabled={Boolean(busy) || problems.length > 0 || (orders.length > 0 && kept.length === 0)} onClick={collect} icon={busy === 'collect' ? Loader2 : PackageCheck}>
                        {asking ? `Yes, collect ${kept.length} and move ${left.length}` : `Plates collected · ${kept.length} of ${orders.length}`}
                    </Button>
                </div>
            ) : <p className="text-xs text-slate-500">The plates incharge collects these.</p>}
            {big && (
                <button type="button" onClick={() => setBig(null)} className="fixed inset-0 z-[60] bg-black/90 flex items-center justify-center p-2">
                    <img src={big} alt="Design OK" className="max-w-full max-h-full object-contain" />
                </button>
            )}
        </Card>
    );
};

export default PlatesToCollect;
