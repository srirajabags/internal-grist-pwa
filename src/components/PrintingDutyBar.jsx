import React from 'react';

const kg = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

// The kgs printed so far, always in the operator's sight, against the least a
// duty should print (user, 26 Dec 2026).
const PrintingDutyBar = ({ progress }) => {
    const { printed, target, left, reached } = progress;
    return (
        <div className={`rounded-xl px-3 py-2 ${reached ? 'bg-emerald-600' : 'bg-fuchsia-700'} text-white`}>
            <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-semibold">Completed</span>
                <span className="tabular-nums"><b className="text-2xl">{kg(printed)}</b>{target ? <span className="text-sm"> / {target} kg</span> : <span className="text-sm"> kg</span>}</span>
            </div>
            {target > 0 && (
                <>
                    <div className="mt-1 h-2 rounded-full bg-white/30 overflow-hidden">
                        <div className="h-full bg-white" style={{ width: `${Math.min(100, (printed / target) * 100)}%` }} />
                    </div>
                    <div className="mt-1 text-sm font-semibold">{reached ? `${target} kg for the 8 hour duty completed` : `${kg(left)} kg more to complete for the 8 hour duty`}</div>
                </>
            )}
        </div>
    );
};

export default PrintingDutyBar;
