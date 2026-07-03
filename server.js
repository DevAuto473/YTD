const express = require('express');
const cors = require('cors');
const path = require('path');
const os = require('os');
const fs = require('fs');
const youtubedl = require('youtube-dl-exec');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors({
    origin: '*', // السماح لجميع النطاقات (Netlify, localhost, إلخ)
    methods: ['GET', 'POST'],
}));
app.use(express.static(path.join(__dirname, 'public')));

// 1. جلب معلومات الفيديو والجودات
app.get('/info', async (req, res) => {
    const url = req.query.url;
    if (!url) return res.status(400).json({ error: 'URL is required' });

    console.log(`[INFO] Fetching metadata for: ${url}`);

    try {
        const info = await youtubedl(url, {
            dumpSingleJson: true,
            noCheckCertificates: true,
            noWarnings: true,
        });

        // كل الجودات التي تحتوي فيديو (مع أو بدون صوت)
        const videoFormats = info.formats.filter(f => f.vcodec !== 'none' && f.height);

        // نجمع الدقات الفريدة ونحدد نوعها
        const resMap = {};
        for (const f of videoFormats) {
            const res = `${f.height}p`;
            if (!resMap[res]) {
                const hasMuxed = info.formats.some(
                    x => x.height === f.height && x.vcodec !== 'none' && x.acodec !== 'none'
                );
                resMap[res] = {
                    resolution: res,
                    height: f.height,
                    // إذا كانت هناك جودة مدمجة فيديو+صوت استخدمها، وإلا سيتم دمجها عبر ffmpeg
                    hasMuxed: hasMuxed,
                };
            }
        }

        // ترتيب من الأعلى للأدنى
        const formats = Object.values(resMap)
            .sort((a, b) => b.height - a.height)
            .map(f => ({
                resolution: f.resolution,
                height: f.height,
                hasMuxed: f.hasMuxed,
                // format string لـ yt-dlp: أفضل فيديو بهذه الدقة + أفضل صوت
                formatStr: `bestvideo[height<=${f.height}]+bestaudio/best[height<=${f.height}]`,
            }));

        // جودات الصوت فقط
        const audioFormats = info.formats
            .filter(f => f.acodec !== 'none' && f.vcodec === 'none' && f.abr)
            .sort((a, b) => b.abr - a.abr)
            .slice(0, 3)
            .map(f => ({
                resolution: 'صوت فقط',
                formatStr: f.format_id,
                ext: f.ext,
                abr: f.abr,
            }));

        res.json({
            title: info.title,
            thumbnail: info.thumbnail,
            formats,
            audioFormats,
        });

    } catch (error) {
        console.error('[ERROR] /info:', error.message);
        res.status(500).json({ error: 'تعذر جلب معلومات الفيديو. تأكد من الرابط وحاول مجدداً.' });
    }
});

// 2. التحميل مع دمج فيديو+صوت عبر ffmpeg
app.get('/download', async (req, res) => {
    const { url, formatStr, type, height } = req.query;
    if (!url) return res.status(400).send('URL is required');

    console.log(`[DOWNLOAD] url=${url} | type=${type} | height=${height}`);

    // ملف مؤقت لحفظ الفيديو المدمج
    const tmpFile = path.join(os.tmpdir(), `ytdl_${Date.now()}.mp4`);

    try {
        let dlFormat = formatStr || `bestvideo[height<=720]+bestaudio/best[height<=720]`;

        if (type === 'audio-only') {
            // تحميل الصوت فقط
            const tmpAudio = path.join(os.tmpdir(), `ytdl_audio_${Date.now()}.m4a`);
            await youtubedl(url, {
                format: formatStr || 'bestaudio',
                output: tmpAudio,
                noCheckCertificates: true,
            });
            res.header('Content-Disposition', `attachment; filename="audio.m4a"`);
            const stream = fs.createReadStream(tmpAudio);
            stream.pipe(res);
            stream.on('end', () => fs.unlink(tmpAudio, () => { }));
            stream.on('error', () => fs.unlink(tmpAudio, () => { }));
            return;
        }

        // تحميل فيديو + صوت مدمجين
        await youtubedl(url, {
            format: dlFormat,
            output: tmpFile,
            mergeOutputFormat: 'mp4',
            noCheckCertificates: true,
        });

        res.header('Content-Disposition', `attachment; filename="video_${height || '720'}p.mp4"`);
        res.header('Content-Type', 'video/mp4');

        const stream = fs.createReadStream(tmpFile);
        stream.pipe(res);
        stream.on('end', () => {
            fs.unlink(tmpFile, () => { });
            console.log(`[DOWNLOAD] Done: ${tmpFile}`);
        });
        stream.on('error', (err) => {
            console.error('[STREAM ERROR]', err);
            fs.unlink(tmpFile, () => { });
        });

    } catch (error) {
        console.error('[ERROR] /download:', error.message);
        fs.unlink(tmpFile, () => { });
        if (!res.headersSent) {
            res.status(500).json({ error: 'فشل التحميل: ' + error.message });
        }
    }
});

app.listen(PORT, () => {
    console.log(`
    =========================================
    Server Running on port ${PORT}
    =========================================
    `);
});