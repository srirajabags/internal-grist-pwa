import { useEffect, useState } from 'react';
import { proofQuery, latestShotsBySubOrder } from '../domain/printing/finalisationProof';

export const DOC_ID = '8vRFY3UUf4spJroktByH4u';

// An approval screenshot is up to 1 MB. Shrunk to this width before it goes on
// the page, a list of 30 rows stays light enough for a phone, and a
// design inside a WhatsApp chat screenshot is still readable.
const THUMB_WIDTH = 480;

const shrink = async (blob) => {
    try {
        const bitmap = await createImageBitmap(blob);
        const scale = Math.min(1, THUMB_WIDTH / bitmap.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(bitmap.width * scale);
        canvas.height = Math.round(bitmap.height * scale);
        canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close?.();
        const small = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.75));
        return URL.createObjectURL(small || blob);
    } catch {
        return URL.createObjectURL(blob);
    }
};

// Each sub-order's design OK screenshots, as small picture URLs. Downloaded a
// few at a time; one that fails is left out rather than failing the list.
export const useDesignShots = (subOrderIds, runSql, getHeaders, getUrl) => {
    const [shots, setShots] = useState(() => new Map());
    const [loading, setLoading] = useState(false);
    const key = subOrderIds.join(',');
    useEffect(() => {
        let cancelled = false;
        const urls = [];
        const load = async () => {
            const q = proofQuery(subOrderIds);
            if (!q) return;
            setLoading(true);
            try {
                const bySo = latestShotsBySubOrder(await runSql(q.sql, q.args));
                const headers = await getHeaders();
                const jobs = [...bySo].flatMap(([so, ids]) => ids.slice(0, 3).map((attId) => ({ so, attId })));
                const out = new Map();
                for (let i = 0; i < jobs.length; i += 4) {
                    await Promise.all(jobs.slice(i, i + 4).map(async ({ so, attId }) => {
                        try {
                            const res = await fetch(getUrl(`/api/docs/${DOC_ID}/attachments/${attId}/download`), { headers });
                            if (!res.ok) return;
                            const type = res.headers.get('content-type') || '';
                            if (!type.startsWith('image/')) return;
                            const url = await shrink(await res.blob());
                            urls.push(url);
                            out.set(so, [...(out.get(so) || []), url]);
                        } catch { /* left out */ }
                    }));
                    if (cancelled) return;
                    setShots(new Map(out));
                }
            } catch { /* the list shows without pictures */ } finally {
                if (!cancelled) setLoading(false);
            }
        };
        load();
        return () => { cancelled = true; urls.forEach((u) => URL.revokeObjectURL(u)); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    return { shots, loading };
};

export default useDesignShots;
