import React, { useEffect, useMemo, useState } from 'react';
import { Tag, Loader2, PackageCheck } from 'lucide-react';
import Card from './Card';
import Button from './Button';
import { collectionRows, vendorPlatesQuery, plateSource, SOURCE, SOURCE_LIST, STATUS, COMPANY_PLATE } from '../domain/printing/printingPlates';
import { designText } from '../domain/printing/plateTable';
import { FactoryDate } from './FactoryDate';
import useDesignShots from '../hooks/useDesignShots';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const SECTIONS = {
    [SOURCE.OLD]: ['Old plates', 'take from the plates godown', 'bg-sky-50 text-sky-900 border-sky-200'],
    [SOURCE.ARRIVED]: ['New plates', 'made by the vendor, arrived at the factory', 'bg-emerald-50 text-emerald-900 border-emerald-200'],
    [SOURCE.AWAITED]: ['New plates not arrived yet', 'still with the vendor; leave unticked', 'bg-amber-50 text-amber-900 border-amber-200']
};
const dayText = (epoch) => new Date(epoch * 1000).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' });
const draftKey = (batch) => `printing-plates-${batch.id}`;
const readDraft = (batch) => {
    try { return JSON.parse(localStorage.getItem(draftKey(batch)) || '[]'); } catch { return []; }
};

// The plates of a batch, a tick for each shop's order. Whoever collects ticks
// what they have in hand; an order left unticked has no plate available, so it
// leaves this batch and is offered again for the next list (user, 26 Dec 2026).
// Ticks are kept on the phone until saved, for a walk round the racks.
const PlatesToCollect = ({ batch, plates, problemsFor, shortFor, canHandle, canKeep, busy, onCollect, runSql, getHeaders, getUrl }) => {
    const [vendorRows, setVendorRows] = useState(null);
    const [vendorError, setVendorError] = useState(null);
    useEffect(() => {
        const q = vendorPlatesQuery(batch.jobs.flatMap((j) => j.subOrders).map((so) => so.id));
        let gone = false;
        (q ? runSql(q.sql, q.args) : Promise.resolve([]))
            .then((found) => { if (!gone) { setVendorRows(found); setVendorError(null); } })
            .catch((err) => { if (!gone) { setVendorRows([]); setVendorError(err.message); } });
        return () => { gone = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [batch]);
    const rows = useMemo(() => collectionRows(batch.jobs, plates)
        .map((r) => ({ ...r, source: r.so ? plateSource(r.so, r.plates, vendorRows) : { kind: SOURCE.OLD } })), [batch, plates, vendorRows]);
    // Until the vendor orders are read, or if they cannot be, one plain list.
    const sections = vendorRows && !vendorError
        ? SOURCE_LIST.map((kind) => ({ kind, rows: rows.filter((r) => r.source.kind === kind) })).filter((s) => s.rows.length)
        : [{ kind: null, rows }];
    const [ticked, setTicked] = useState(() => new Set(readDraft(batch)));
    // Orders whose bags or sheets are at the press already; the rest are ticked
    // later, on MaterialsToKeep (user, 26 Dec 2026).
    const [bags, setBags] = useState(() => new Set());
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
    const toggleBags = (id) => setBags((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });
    const collect = async () => {
        if (left.length && !asking) { setAsking(true); return; }
        if (await onCollect(keptIds, new Set([...bags].filter((id) => keptIds.has(id))))) {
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
            {vendorError && <p className="text-xs text-rose-600">Could not read which plates are new: {vendorError}</p>}
            {sections.map((section) => (
            <div key={section.kind || 'all'}>
            {section.kind && (
                <div className={`mt-2 rounded-lg border px-3 py-2 ${SECTIONS[section.kind][2]}`}>
                    <div className="text-sm font-bold">{SECTIONS[section.kind][0]} · {section.rows.length}</div>
                    <div className="text-xs">{SECTIONS[section.kind][1]}</div>
                </div>
            )}
            <div className="divide-y divide-slate-100">
                {section.rows.map(({ key, job, so, plates: own, source }) => {
                    const lead = own[0];
                    const status = own.find((p) => p.status !== STATUS.IN_RACK)?.status;
                    const on = !so || ticked.has(so.id);
                    return (
                        <div key={key} className={`py-2.5 ${on && canHandle ? 'bg-emerald-50' : ''}`}>
                        <label className="flex items-center gap-3">
                            {canHandle && <input type="checkbox" aria-label={`Collected ${so ? so.shop : 'company plate'}`} checked={on} disabled={!so || Boolean(busy)} onChange={() => toggle(so.id)} className="w-6 h-6 shrink-0 accent-emerald-600" />}
                            <div className="w-16 shrink-0">
                                <div className="text-base font-bold text-rose-700 tabular-nums">{lead ? (lead.rackCode || lead.rack || (lead.plateType === COMPANY_PLATE ? 'Company' : '?')) : section.kind === SOURCE.OLD ? 'No rack' : 'New'}</div>
                                <div className="text-[11px] text-slate-400 tabular-nums">{lead ? lead.plateNo : section.kind === SOURCE.OLD ? 'not on register' : 'from vendor'}</div>
                            </div>
                            <div className="min-w-0 flex-1">
                                <div className="text-sm font-semibold text-slate-800 leading-snug">{so ? so.shop : 'Company plate'}</div>
                                <div className="text-xs text-slate-500">
                                    {so && <><FactoryDate value={so.factoryDate} />{' '}</>}
                                    {[so?.orderId, so && `${so.model} ${so.bagW}x${so.bagH}`, job.colours, lead ? designText(lead) : plural(Number(so?.plateCount) || 1, 'plate')].filter(Boolean).join(' · ')}
                                </div>
                                {section.kind && section.kind !== SOURCE.OLD && (
                                    <div className="text-xs font-semibold text-slate-700">
                                        {source.orderedOn || source.vendor ? `${source.vendor || 'Vendor'}${source.orderedOn ? ` · ordered ${dayText(source.orderedOn)}` : ''}` : 'Not ordered yet'}
                                    </div>
                                )}
                            </div>
                            {status && <span className="shrink-0 rounded-md px-2 py-0.5 text-[10px] font-semibold text-amber-700 bg-amber-50 ring-1 ring-amber-200">{status}</span>}
                        </label>
                        {so && canKeep && on && (
                            <label className="mt-2 ml-9 flex items-center gap-3 rounded-lg bg-white border border-slate-200 px-3 py-2 text-sm text-slate-700">
                                <input type="checkbox" checked={bags.has(so.id)} disabled={Boolean(busy)} onChange={() => toggleBags(so.id)} className="w-6 h-6 shrink-0 accent-emerald-600" />
                                {so.model === 'STITCHING' ? 'Sheets' : 'Bags'} also kept at the printing area
                            </label>
                        )}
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
            </div>
            ))}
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
