import React, { useState } from 'react';
import { Package, PackageCheck, Loader2, CheckCircle2 } from 'lucide-react';
import Card from './Card';
import Button from './Button';
import { FactoryDate } from './FactoryDate';
import { materialRows } from '../domain/printing/printingEntry';

const itemOf = (so) => (so?.model === 'STITCHING' ? 'Sheets' : 'Bags');

// The bags or sheets of each shop, ticked by whoever brings them from production
// to the press (user, 26 Dec 2026). The operator's boxes for a shop open once it
// is ticked, and a saved tick stays. The plates were ticked before this.
const MaterialsToKeep = ({ batch, canKeep, busy, onKeep, onMissing }) => {
    const [ticked, setTicked] = useState(() => new Set());
    const [asking, setAsking] = useState(null); // the row being set aside
    const rows = materialRows(batch);
    const waiting = rows.filter(({ out }) => !out.materialsKept);
    if (!rows.length) return null;
    const chosen = waiting.filter(({ out }) => ticked.has(out.id)).map(({ out }) => out.id);
    const all = waiting.length > 0 && chosen.length === waiting.length;
    const toggle = (id) => setTicked((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });

    if (!waiting.length) {
        return (
            <Card className="p-3 flex items-center gap-2 text-sm text-emerald-700">
                <CheckCircle2 size={16} className="shrink-0" /> Plates and bags/sheets of all {rows.length} shops are at the printing area.
            </Card>
        );
    }
    if (!canKeep) {
        return (
            <Card className="p-3 flex items-center gap-2 text-sm text-slate-600">
                <Package size={16} className="shrink-0" /> Bags/sheets kept at the printing area: {rows.length - waiting.length} of {rows.length} shops.
            </Card>
        );
    }
    return (
        <Card className="p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-slate-800"><Package size={16} /> Bags/sheets to keep · {rows.length - waiting.length} of {rows.length} done</div>
                <button type="button" onClick={() => setTicked(all ? new Set() : new Set(waiting.map(({ out }) => out.id)))}
                    className="py-1 text-sm font-semibold text-fuchsia-700 underline shrink-0">{all ? 'Untick all' : 'Tick all'}</button>
            </div>
            <p className="text-xs text-slate-500">Tick each shop when its bags or sheets are beside the printing list. The operator can print only ticked shops. A saved tick cannot be changed. If the bags did not come, press Not available: the shop goes to Pending for the next list.</p>
            <div className="divide-y divide-slate-100">
                {waiting.map(({ job, out }) => {
                    const so = out.subOrders[0];
                    return (
                        <div key={out.id} className={`py-3 ${ticked.has(out.id) ? 'bg-emerald-50' : ''}`}>
                        <label className="flex items-center gap-3">
                            <input type="checkbox" checked={ticked.has(out.id)} disabled={Boolean(busy)} onChange={() => toggle(out.id)} className="w-6 h-6 shrink-0 accent-emerald-600" />
                            <div className="min-w-0 flex-1">
                                <div className="text-sm font-semibold text-slate-800 leading-snug">{out.shop}</div>
                                <div className="text-xs text-slate-500">
                                    <FactoryDate value={so?.factoryDate} />{' '}
                                    {[so?.orderId, so && `${so.model} ${so.model === 'STITCHING' && so.sheetSize ? so.sheetSize : `${so.bagW}x${so.bagH}`}`, so?.qty && `${so.qty} ${String(so.qtyType || '').toUpperCase() === 'PIECES' ? 'pcs' : 'kg'}`, `print ${job.colours}`].filter(Boolean).join(' · ')}
                                </div>
                            </div>
                            <span className="text-xs font-semibold text-slate-500 shrink-0">{itemOf(so)}</span>
                        </label>
                        {asking === out.id ? (
                            <div className="mt-2 ml-9 rounded-lg bg-amber-50 border border-amber-200 p-2 text-sm text-amber-900">
                                {itemOf(so)} not available? This shop leaves the list and goes to Pending. Put its plate back in the rack.
                                <div className="mt-2 flex gap-2">
                                    <Button variant="secondary" onClick={() => setAsking(null)}>Back</Button>
                                    <Button className="flex-1 !bg-amber-600 hover:!bg-amber-700" disabled={Boolean(busy)} onClick={async () => { await onMissing(job, out); setAsking(null); }}>Yes, move to Pending</Button>
                                </div>
                            </div>
                        ) : !ticked.has(out.id) && (
                            <button type="button" disabled={Boolean(busy)} onClick={() => setAsking(out.id)} className="ml-9 mt-1 py-1 text-xs font-semibold text-amber-800 underline">Not available</button>
                        )}
                        </div>
                    );
                })}
            </div>
            <Button className="w-full" disabled={Boolean(busy) || !chosen.length} onClick={() => onKeep(chosen)} icon={busy === 'keep' ? Loader2 : PackageCheck}>
                {chosen.length ? `Kept at printing area · ${chosen.length} shop${chosen.length === 1 ? '' : 's'}` : 'Tick the shops first'}
            </Button>
        </Card>
    );
};

export default MaterialsToKeep;
