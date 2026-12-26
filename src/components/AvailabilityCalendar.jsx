import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];

// Dates are handled as plain 'YYYY-MM-DD' strings on a UTC clock so the grid
// never drifts by a day in the local timezone.
const ymd = (dt) => dt.toISOString().slice(0, 10);
const monthOf = (d) => d.slice(0, 7);
const shiftMonth = (cursor, delta) => {
    const [y, m] = cursor.split('-').map(Number);
    return monthOf(ymd(new Date(Date.UTC(y, m - 1 + delta, 1))));
};

// Month grid for picking the from/to range. Each day carries the number of
// sub-orders still available on that date — i.e. with no job
// yet — so whoever plans can see which dates are worth including. Used by
// production batches and by the printing lists.
const AvailabilityCalendar = ({ counts, from, to, minDate, maxDate, onPick, loading, hint }) => {
    const [cursor, setCursor] = useState(() => monthOf(from || maxDate));

    // Follow the inputs when a date is typed in directly.
    useEffect(() => { if (from) setCursor(monthOf(from)); }, [from]);

    const [y, m] = cursor.split('-').map(Number);
    const lead = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells = [
        ...Array(lead).fill(null),
        ...Array.from({ length: daysInMonth }, (_, i) => ymd(new Date(Date.UTC(y, m - 1, i + 1))))
    ];

    const canPrev = shiftMonth(cursor, -1) >= monthOf(minDate);
    const canNext = shiftMonth(cursor, 1) <= monthOf(maxDate);
    const navCls = (on) => `p-1.5 rounded-lg ${on ? 'text-slate-500 hover:bg-slate-100' : 'text-slate-200 cursor-default'}`;

    return (
        <div className="mt-2 bg-white border border-slate-200 rounded-xl p-2.5">
            <div className="flex items-center justify-between mb-1.5">
                <button type="button" disabled={!canPrev} className={navCls(canPrev)}
                    onClick={() => setCursor(shiftMonth(cursor, -1))}>
                    <ChevronLeft size={16} />
                </button>
                <span className="text-sm font-semibold text-slate-700 flex items-center gap-2">
                    {MONTH_NAMES[m - 1]} {y}
                    {loading && <Loader2 size={13} className="animate-spin text-slate-400" />}
                </span>
                <button type="button" disabled={!canNext} className={navCls(canNext)}
                    onClick={() => setCursor(shiftMonth(cursor, 1))}>
                    <ChevronRight size={16} />
                </button>
            </div>
            <div className="grid grid-cols-7 gap-1 text-center text-[10px] text-slate-400 mb-1">
                {WEEKDAYS.map((d, i) => <span key={i}>{d}</span>)}
            </div>
            <div className="grid grid-cols-7 gap-1">
                {cells.map((d, i) => {
                    if (!d) return <span key={`p${i}`} />;
                    const out = d < minDate || d > maxDate;
                    const count = counts.get(d) || 0;
                    const isStart = d === from;
                    const isEnd = d === (to || from);
                    const inRange = from && d >= from && (to ? d <= to : d <= maxDate);
                    const cls = out
                        ? 'text-slate-300 cursor-default'
                        : isStart || isEnd
                            ? 'bg-amber-600 text-white border-amber-600'
                            : inRange
                                ? 'bg-amber-50 text-amber-900 border-amber-200'
                                : count > 0
                                    ? 'bg-white text-slate-700 border-slate-200 hover:border-amber-400'
                                    : 'bg-white text-slate-400 border-slate-100 hover:border-amber-300';
                    return (
                        <button
                            key={d}
                            type="button"
                            disabled={out}
                            onClick={() => onPick(d)}
                            className={`h-11 rounded-lg border flex flex-col items-center justify-center leading-none ${cls}`}
                        >
                            <span className="text-xs font-medium">{Number(d.slice(8))}</span>
                            {!out && (
                                <span className={`text-[10px] mt-0.5 font-semibold ${isStart || isEnd ? 'text-amber-50'
                                    : count > 0 ? 'text-amber-700' : 'text-slate-300'}`}>
                                    {count > 0 ? count : '·'}
                                </span>
                            )}
                        </button>
                    );
                })}
            </div>
            <p className="text-[11px] text-slate-400 mt-2">{hint}</p>
        </div>
    );
};

export default AvailabilityCalendar;
