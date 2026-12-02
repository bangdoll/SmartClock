// The MOENV gallery publishes timestamped, static station images.
const gallery = 'https://airtw.moenv.gov.tw/ajax.aspx?Target=SitePhoto';

function zhongshanPhoto(records) {
    const galleryHtml = records?.[0]?.Site_Pic;
    if (typeof galleryHtml !== 'string') return null;
    const match = galleryHtml.match(/AirSitePic\/(\d{8})\/012-(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})\.jpg/i);
    if (!match) return null;
    const [path, folder, year, month, day, hour, minute] = match;
    if (folder !== year + month + day) return null;
    const publishedAt = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:00+08:00`);
    if (!Number.isFinite(publishedAt)) return null;
    return { url: 'https://airtw.moenv.gov.tw/' + path, publishedAt };
}

async function taipeiSky(req, res) {
    try {
        const upstream = await fetch(gallery, { signal: AbortSignal.timeout(8000) });
        if (!upstream.ok) throw new Error('Station gallery unavailable');
        const photo = zhongshanPhoto(await upstream.json());
        if (!photo) throw new Error('Station photo unavailable');
        res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=120');
        return res.status(200).json(photo);
    } catch {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(503).json({ error: '測站影像暫時無法取得' });
    }
}

module.exports = taipeiSky;
