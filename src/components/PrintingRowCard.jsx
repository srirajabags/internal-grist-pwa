import React, { useState } from 'react';
import { FactoryDate } from './FactoryDate';
import { targetText } from '../domain/printing/printingSheet';

// One row as a card, for a phone.
// `done` dulls a finished shop, so the ones still to print stand out (user, 26 Dec 2026).
const RowCard = ({ row, pics = [], done = false, children }) => {
    const [big, setBig] = useState(null);
    return (
    <div className={`rounded-xl border p-3 space-y-2 ${done ? 'border-slate-200 bg-slate-100 opacity-50 grayscale' : 'border-slate-300 bg-white shadow-sm'}`}>
        <div className="flex items-start gap-2">
            <span className="text-xs font-bold text-slate-400 w-5 shrink-0">{row.no}</span>
            <div className="min-w-0 flex-1">
                <div className="font-semibold text-slate-900 leading-snug">{row.shop}</div>
                <div className="text-xs text-slate-500">{row.city}{row.urgent && <b className="ml-1 text-rose-600">URGENT</b>}</div>
            </div>
            <span className="px-2 py-0.5 rounded-md bg-fuchsia-50 text-fuchsia-800 text-xs font-semibold shrink-0">{row.printing}</span>
        </div>
        {pics.length > 0 && (
            <div className="flex gap-1 overflow-x-auto">
                {pics.map((src) => (
                    <button key={src} type="button" onClick={() => setBig(src)} className="shrink-0">
                        <img src={src} alt="Design OK" className="h-28 rounded-md border border-slate-200 object-contain" />
                    </button>
                ))}
            </div>
        )}
        <div className="text-xs text-slate-600">
            <FactoryDate value={row.factoryAt} /> {row.orderId} ({row.subOrderId}) · {row.model} · {row.size} · {row.gsm} GSM{row.bagColour ? ` · ${row.bagColour}` : ''}
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="text-base font-bold text-slate-900">{targetText(row)}</span>
            <span className="text-xs text-slate-500">{row.plate}{row.plates ? ` · ${row.plates} plate${row.plates === 1 ? '' : 's'}` : ''}</span>
        </div>
        {children}
        {big && (
            <button type="button" onClick={() => setBig(null)} className="fixed inset-0 z-[60] bg-black/90 flex items-center justify-center p-2">
                <img src={big} alt="Design OK" className="max-w-full max-h-full object-contain" />
            </button>
        )}
    </div>
    );
};

export default RowCard;
