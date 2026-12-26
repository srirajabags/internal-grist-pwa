import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, X } from 'lucide-react';
import { DOC_ID } from '../hooks/useDesignShots';

// One order's design OK screenshots, full size, fetched when it is opened.
// `attIds` are Grist attachment ids. Tap anywhere to close.
const DesignShotViewer = ({ title, attIds, getHeaders, getUrl, onClose }) => {
    const [urls, setUrls] = useState([]);
    const [loading, setLoading] = useState(true);
    const key = attIds.join(',');
    useEffect(() => {
        let cancelled = false;
        const made = [];
        const load = async () => {
            try {
                const headers = await getHeaders();
                const got = await Promise.all(attIds.map(async (id) => {
                    try {
                        const res = await fetch(getUrl(`/api/docs/${DOC_ID}/attachments/${id}/download`), { headers });
                        if (!res.ok || !(res.headers.get('content-type') || '').startsWith('image/')) return null;
                        const blob = await res.blob();
                        if (cancelled) return null;
                        const url = URL.createObjectURL(blob);
                        made.push(url);
                        return url;
                    } catch { return null; }
                }));
                if (!cancelled) setUrls(got.filter(Boolean));
            } catch { /* said below: could not be opened */ } finally {
                if (!cancelled) setLoading(false);
            }
        };
        load();
        return () => { cancelled = true; made.forEach((u) => URL.revokeObjectURL(u)); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);

    return createPortal(
        <div onClick={onClose} className="design-viewer fixed inset-0 z-[60] bg-black/90 flex flex-col">
            <div className="flex items-center gap-2 p-3 text-white">
                <div className="flex-1 min-w-0 text-sm font-semibold truncate">{title}</div>
                <button type="button" aria-label="Close" className="p-2"><X size={22} /></button>
            </div>
            <div className="flex-1 min-h-0 overflow-auto p-2 space-y-2 flex flex-col items-center">
                {loading && <Loader2 size={28} className="animate-spin text-white m-auto" />}
                {!loading && !urls.length && <p className="text-white text-sm m-auto">The picture could not be opened. Close and try again.</p>}
                {urls.map((u) => <img key={u} src={u} alt="Design OK" className="max-w-full my-auto object-contain" />)}
            </div>
        </div>,
        document.body
    );
};

export default DesignShotViewer;
