const express = require('express');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const systemManager = require('../services/systemManager');
const likeService = require('../services/youtubeLikeService');
const streamGoalService = require('../services/streamGoalService');
const youtubeChatService = require('../services/youtubeChatService');
const predictService = require('../services/predictService');
const emojiService = require('../services/emojiService');
const webhookController = require('../controllers/webhookController');
const aiParserService = require('../services/aiParserService');

const ROOT_DIR = path.join(__dirname, '..');
const PATHS = {
    alert: path.join(ROOT_DIR, 'public/alert/config.json'),
    goal: path.join(ROOT_DIR, 'public/goal/goal.json'),
    like: path.join(ROOT_DIR, 'public/like/like.json'),
    countdown: path.join(ROOT_DIR, 'public/countdown/countdown.json'),
    decor: path.join(ROOT_DIR, 'public/decor/decor.json'),
    env: path.join(ROOT_DIR, '.env')
};

const ENV_KEYS = [
    'PORT',
    'WEBHOOK_SECRET',
    'NGROK_AUTHTOKEN',
    'NGROK_DOMAIN',
    'AI_PROVIDER',
    'GEMINI_API_KEY',
    'GEMINI_MODEL',
    'GROQ_API_KEY',
    'GROQ_MODEL',
    'OPENAI_API_KEY',
    'OPENAI_MODEL',
    'YOUTUBE_API_KEY'
];

// Chỉ cho phép truy cập từ máy cục bộ (chặn truy cập Admin/Config qua Ngrok public)
function requireLocalhost(req, res, next) {
    const remote = req.socket?.remoteAddress || '';
    const hasForwarded = Boolean(req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']);
    const isLocalIp = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';

    if (!isLocalIp || hasForwarded) {
        return res.status(403).json({ error: 'Forbidden: Control Panel chỉ cho phép truy cập trên máy chủ cục bộ (localhost).' });
    }
    next();
}

function readJsonFile(filePath, fallback = {}) {
    try {
        if (fs.existsSync(filePath)) {
            return JSON.parse(fs.readFileSync(filePath, 'utf8'));
        }
    } catch (e) {
        console.error(`[Admin] Lỗi đọc ${filePath}:`, e.message);
    }
    return fallback;
}

function readEnvMap() {
    const result = {};
    for (const k of ENV_KEYS) result[k] = '';

    if (fs.existsSync(PATHS.env)) {
        const lines = fs.readFileSync(PATHS.env, 'utf8').split(/\r?\n/);
        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) continue;
            const eqIdx = trimmed.indexOf('=');
            if (eqIdx === -1) continue;
            const key = trimmed.slice(0, eqIdx).trim();
            let val = trimmed.slice(eqIdx + 1).trim();
            if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
                val = val.slice(1, -1);
            }
            if (ENV_KEYS.includes(key)) {
                result[key] = val;
            }
        }
    }
    return result;
}

function writeEnvMap(updates) {
    const existingLines = fs.existsSync(PATHS.env)
        ? fs.readFileSync(PATHS.env, 'utf8').split(/\r?\n/)
        : [];

    const remaining = new Set(ENV_KEYS.filter((k) => updates[k] !== undefined));
    const newLines = existingLines.map((line) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) return line;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx === -1) return line;
        const key = trimmed.slice(0, eqIdx).trim();
        if (remaining.has(key)) {
            remaining.delete(key);
            const safeVal = String(updates[key] ?? '').replace(/[\r\n]/g, '');
            return `${key}=${safeVal}`;
        }
        return line;
    });

    for (const key of remaining) {
        const safeVal = String(updates[key] ?? '').replace(/[\r\n]/g, '');
        newLines.push(`${key}=${safeVal}`);
    }

    fs.writeFileSync(PATHS.env, newLines.join('\n'), 'utf8');
    systemManager.reloadEnv();
}

function runGit(args, timeoutMs = 25000) {
    return new Promise((resolve, reject) => {
        execFile('git', args, { cwd: ROOT_DIR, timeout: timeoutMs }, (err, stdout, stderr) => {
            if (err) {
                const detail = (stderr || stdout || err.message || '').trim();
                return reject(new Error(detail));
            }
            resolve((stdout || '').trim());
        });
    });
}

function createAdminRouter(io, lifecycle = {}) {
    const router = express.Router();
    router.use(requireLocalhost);

    // Tắt server & CMD khi cửa sổ Donation Studio đóng (có trễ 2.5s để không tắt nhầm khi F5)
    router.post('/shutdown', (req, res) => {
        if (typeof lifecycle.scheduleShutdown === 'function') {
            lifecycle.scheduleShutdown(2500);
        }
        res.json({ ok: true });
    });

    // Trạng thái hệ thống + log gần đây
    router.get('/status', (req, res) => {
        res.json({
            ...systemManager.getStatus(),
            logs: systemManager.logs
        });
    });

    // Bắt đầu chạy toàn bộ dịch vụ
    router.post('/start', async (req, res) => {
        try {
            const status = await systemManager.start();
            res.json({ ok: true, status });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // Dừng toàn bộ dịch vụ
    router.post('/stop', async (req, res) => {
        try {
            const status = await systemManager.stop();
            res.json({ ok: true, status });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // Xóa bộ đệm log
    router.post('/logs/clear', (req, res) => {
        systemManager.clearLogs();
        res.json({ ok: true });
    });

    // Đọc cấu hình theo tab
    router.get('/config/:type', (req, res) => {
        const { type } = req.params;
        if (type === 'env') {
            return res.json(readEnvMap());
        }
        if (type === 'goal') {
            return res.json(streamGoalService.buildGoalPayload(streamGoalService.getGoalConfig()));
        }
        if (!PATHS[type]) {
            return res.status(400).json({ error: 'Loại cấu hình không hợp lệ' });
        }
        res.json(readJsonFile(PATHS[type]));
    });

    // Lưu cấu hình theo tab & đẩy realtime xuống OBS
    router.put('/config/:type', (req, res) => {
        const { type } = req.params;
        const payload = req.body;

        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return res.status(400).json({ error: 'Dữ liệu cấu hình không hợp lệ' });
        }

        try {
            if (type === 'env') {
                writeEnvMap(payload);
                console.log('⚙️ [Admin] Đã lưu cấu hình .env.');
                return res.json({ ok: true, data: readEnvMap() });
            }

            if (!PATHS[type]) {
                return res.status(400).json({ error: 'Loại cấu hình không hợp lệ' });
            }

            if (type === 'goal') {
                const existingGoal = streamGoalService.getGoalConfig();
                const mergedSub = {
                    ...existingGoal.subathon,
                    ...(payload.subathon || {})
                };
                if (payload.mode === 'subathon' && systemManager.running && !mergedSub.real_start_time) {
                    mergedSub.real_start_time = new Date().toISOString();
                }
                const saved = streamGoalService.saveGoalConfig({
                    ...existingGoal,
                    ...payload,
                    subathon: mergedSub
                });
                const emitted = streamGoalService.emitGoal(io, saved);
                console.log(`🎯 [Admin] Đã lưu goal.json (chế độ: ${saved.mode}) và cập nhật OBS.`);
                return res.json({ ok: true, data: emitted });
            } else if (type === 'like') {
                likeService.saveLikeConfig(payload);
                io.emit('update_like', {
                    current: payload.current,
                    target: payload.target,
                    delta: 0,
                    title: payload.title,
                    opacity: payload.opacity
                });
                console.log('👍 [Admin] Đã lưu like.json và cập nhật OBS.');
            } else if (type === 'countdown') {
                const existing = readJsonFile(PATHS.countdown);
                const merged = {
                    ...existing,
                    ...payload,
                    real_start_time: new Date().toISOString()
                };
                fs.writeFileSync(PATHS.countdown, JSON.stringify(merged, null, 2), 'utf8');
                io.emit('update_countdown', merged);
                console.log('⏱️ [Admin] Đã lưu countdown.json và cập nhật OBS.');
                return res.json({ ok: true, data: merged });
            } else if (type === 'alert') {
                fs.writeFileSync(PATHS.alert, JSON.stringify(payload, null, 2), 'utf8');
                console.log('🔔 [Admin] Đã lưu alert/config.json.');
            } else if (type === 'decor') {
                const validTheme = ['none', 'christmas', 'tet'].includes(payload.theme) ? payload.theme : 'christmas';
                const normalized = {
                    enabled: validTheme !== 'none' && Boolean(payload.enabled),
                    theme: validTheme,
                    opacity: payload.opacity !== undefined && payload.opacity !== null
                        ? Math.min(1, Math.max(0, Number(payload.opacity)))
                        : 0.9,
                    scale: Math.min(1.6, Math.max(0.5, Number(payload.scale) || 1)),
                    enable_particles: payload.enable_particles !== false
                };
                fs.writeFileSync(PATHS.decor, JSON.stringify(normalized, null, 2), 'utf8');
                io.emit('update_decor', normalized);
                console.log(`✨ [Admin] Đã lưu decor.json (${normalized.enabled ? normalized.theme : 'không decor'}) và cập nhật OBS.`);
                return res.json({ ok: true, data: normalized });
            }

            res.json({ ok: true, data: payload });
        } catch (err) {
            console.error(`[Admin] Lỗi lưu config ${type}:`, err.message);
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // Test full Alert Donate như thật (sound donate + hiển thị + mưa item + giọng đọc VieNeu-TTS; không lưu DB/Goal)
    router.post('/test/alert', async (req, res) => {
        try {
            const alertConfig = webhookController.loadAlertConfig();
            const name = (req.body?.name || 'Người xem thử nghiệm').trim();
            const amount = parseInt(req.body?.amount, 10) || 50000;
            const message = (req.body?.message || 'Chúc streamer buổi live vui vẻ!').trim();
            const tiers = alertConfig.rainTiers || { tier1_min: 0, tier2_min: 20000, tier3_min: 50000, tier4_min: 100000 };

            let rainItem = 1;
            if (amount >= tiers.tier4_min) rainItem = 4;
            else if (amount >= tiers.tier3_min) rainItem = 3;
            else if (amount >= tiers.tier2_min) rainItem = 2;

            const donationInfo = {
                event_id: `test_${Date.now()}`,
                bank_code: 'TEST',
                account_no: name,
                amount,
                description: message,
                transaction_date: new Date().toISOString(),
                rain_item: rainItem,
                rain_density: alertConfig.rainDensity ?? 1,
                alert_sound_volume: alertConfig.alertSoundVolume,
                tts_volume: alertConfig.ttsVolume
            };

            const alertSoundUrl = webhookController.resolveAlertSoundUrl(alertConfig);
            if (alertSoundUrl) {
                donationInfo.alert_sound_url = alertSoundUrl;
            }

            const ttsUrl = await webhookController.generateDonationTts(donationInfo, alertConfig);
            if (ttsUrl) {
                donationInfo.local_tts_url = ttsUrl;
            }

            io.emit('new_donation', donationInfo);
            console.log(`🧪 [Test Alert] Đã gửi thông báo thử (full sound + TTS): ${name} - ${amount.toLocaleString('vi-VN')}đ`);
            res.json({ ok: true, donation: donationInfo });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // Test nhanh Goal (hỗ trợ cả chế độ Donation lẫn Subathon)
    router.post('/test/goal', (req, res) => {
        try {
            const goalData = streamGoalService.getGoalConfig();
            if (req.body?.reset !== undefined) {
                goalData.current = parseInt(req.body.reset, 10) || 0;
                const saved = streamGoalService.saveGoalConfig(goalData);
                const emitted = streamGoalService.emitGoal(io, saved);
                console.log(`🧪 [Test Goal] Đã reset current về ${saved.current.toLocaleString('vi-VN')}đ`);
                return res.json({ ok: true, data: emitted });
            }
            const amount = parseInt(req.body?.amount, 10) || 50000;
            const emitted = streamGoalService.applyDonation(amount, io);
            res.json({ ok: true, data: emitted });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // Test nhanh Like
    router.post('/test/like', (req, res) => {
        try {
            const config = likeService.getLikeConfig();
            let delta = 0;
            if (req.body?.reset !== undefined) {
                config.current = parseInt(req.body.reset, 10) || 0;
            } else {
                delta = parseInt(req.body?.delta, 10) || 1;
                config.current = (Number(config.current) || 0) + delta;
            }
            likeService.saveLikeConfig(config);
            io.emit('update_like', {
                current: config.current,
                target: config.target,
                delta,
                title: config.title,
                opacity: config.opacity
            });
            if (delta > 0) {
                streamGoalService.applyLikeBonus(delta, io);
            }
            console.log(`🧪 [Test Like] Current mới: ${config.current}/${config.target}`);
            res.json({ ok: true, data: config });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // Test cộng Sub YouTube cho chế độ Goal Subathon
    router.post('/test/sub', (req, res) => {
        try {
            const delta = parseInt(req.body?.delta, 10) || 1;
            const emitted = streamGoalService.applySubBonus(delta, io);
            if (!emitted) {
                return res.status(400).json({ ok: false, error: 'Hãy chuyển Goal sang chế độ Tính Giờ Stream (Subathon) trước.' });
            }
            res.json({ ok: true, data: emitted });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // Lấy số Sub YouTube hiện tại làm mốc khởi điểm
    router.post('/subathon/sync-subs', async (req, res) => {
        try {
            const cfg = streamGoalService.getGoalConfig();
            const channelInput = (req.body?.youtube_channel || cfg.subathon.youtube_channel || '').trim();
            if (!channelInput) {
                return res.status(400).json({ ok: false, error: 'Vui lòng nhập Link, @handle hoặc Channel ID YouTube trước.' });
            }
            const subCount = await streamGoalService.fetchYouTubeSubscribers(channelInput);
            if (subCount === null) {
                return res.status(400).json({ ok: false, error: 'Không thể lấy số Sub từ kênh này. Hãy kiểm tra lại link kênh hoặc YOUTUBE_API_KEY.' });
            }
            cfg.subathon.youtube_channel = channelInput;
            cfg.subathon.initial_subs = subCount;
            cfg.subathon.current_subs = subCount;
            const saved = streamGoalService.saveGoalConfig(cfg);
            const emitted = streamGoalService.emitGoal(io, saved);
            console.log(`📌 [Subathon] Đã chốt mốc Sub khởi điểm: ${subCount}`);
            res.json({ ok: true, subCount, data: emitted });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // Reset toàn bộ giờ đã chạy & phút thưởng của chế độ Subathon
    router.post('/subathon/reset', (req, res) => {
        try {
            const cfg = streamGoalService.getGoalConfig();
            cfg.subathon.elapsed_seconds = 0;
            cfg.subathon.bonus_like_minutes = 0;
            cfg.subathon.bonus_sub_minutes = 0;
            cfg.subathon.bonus_donate_minutes = 0;
            cfg.subathon.total_donated = 0;
            cfg.subathon.real_start_time = systemManager.running ? new Date().toISOString() : '';
            const saved = streamGoalService.saveGoalConfig(cfg);
            const emitted = streamGoalService.emitGoal(io, saved);
            console.log('🔄 [Subathon] Đã reset giờ đã chạy và toàn bộ phút thưởng về 0.');
            res.json({ ok: true, data: emitted });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // Lấy thông tin Top 1 tương tác (YouTube Live Chat #1)
    router.get('/top-chatter', (req, res) => {
        res.json({
            top1: youtubeChatService.getTopChatter()
        });
    });

    // Reset Top 1 tương tác phiên hiện tại
    router.post('/top-chatter/reset', (req, res) => {
        youtubeChatService.resetTopChatter(io);
        res.json({ ok: true, top1: null });
    });

    // Test hiển thị Top 1 tương tác bên cạnh Behemoth
    router.post('/top-chatter/test', (req, res) => {
        const top1 = youtubeChatService.setTestTopChatter(
            req.body?.name,
            req.body?.avatar,
            io
        );
        res.json({ ok: true, top1 });
    });

    // Test AI Parsing trực tiếp với 1 chuỗi content ngân hàng mẫu
    router.post('/test/ai', async (req, res) => {
        try {
            const rawText = String(req.body?.text || '').trim();
            const receiverName = String(req.body?.receiverName || '').trim();
            if (!rawText) {
                return res.status(400).json({ ok: false, error: 'Vui lòng nhập chuỗi nội dung giao dịch để test.' });
            }
            const t0 = Date.now();
            const result = await aiParserService.extractDonationInfo(rawText, receiverName, true);
            const elapsedMs = Date.now() - t0;
            res.json({ ok: true, result, elapsedMs });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // Cộng / trừ giờ thủ công cho Subathon Countdown (cập nhật thời gian còn lại hiện tại)
    router.post('/countdown/adjust', (req, res) => {
        try {
            const sign = Number(req.body?.sign) < 0 ? -1 : 1;
            const hours = Math.max(0, parseInt(req.body?.hours, 10) || 0);
            const minutes = Math.max(0, parseInt(req.body?.minutes, 10) || 0);
            const deltaSec = sign * (hours * 3600 + minutes * 60);
            if (deltaSec === 0) {
                return res.status(400).json({ ok: false, error: 'Vui lòng chọn số giờ hoặc phút lớn hơn 0.' });
            }

            const existing = readJsonFile(PATHS.countdown, {
                title: '🔴 SUBATHON',
                start: '00:00:00',
                end: '04:00:00',
                limit: '18:00:00',
                incrementPerHundred: 60,
                enemySize: 2,
                real_start_time: new Date().toISOString()
            });

            const now = Date.now();
            const parts = String(existing.end || '00:00:00').split(':').map(Number);
            const baseRemainingSec = (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);
            let elapsed = 0;
            if (existing.real_start_time) {
                elapsed = Math.max(0, Math.floor((now - new Date(existing.real_start_time).getTime()) / 1000));
            }
            const curRemainingSec = Math.max(0, baseRemainingSec - elapsed);
            const newRemainingSec = Math.max(0, curRemainingSec + deltaSec);

            const h = Math.floor(newRemainingSec / 3600);
            const m = Math.floor((newRemainingSec % 3600) / 60);
            const s = Math.floor(newRemainingSec % 60);
            const newEndStr = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;

            const updated = {
                ...existing,
                end: newEndStr,
                real_start_time: new Date(now).toISOString()
            };
            fs.writeFileSync(PATHS.countdown, JSON.stringify(updated, null, 2), 'utf8');
            io.emit('update_countdown', updated);
            const signStr = sign > 0 ? '+' : '-';
            console.log(`⏱️ [Countdown] Đã ${sign > 0 ? 'cộng' : 'trừ'} thủ công ${signStr}${hours}h ${minutes}p → Thời gian còn lại mới: ${newEndStr}`);
            res.json({ ok: true, data: updated });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // ===== Emoji Trigger Overlay Endpoints =====
    router.get('/emoji', (req, res) => {
        res.json({ ok: true, data: emojiService.getConfig() });
    });

    router.put('/emoji/toggle', (req, res) => {
        try {
            const data = emojiService.setEnabled(req.body?.enabled);
            res.json({ ok: true, data });
        } catch (err) {
            res.status(400).json({ ok: false, error: err.message });
        }
    });

    router.post('/emoji/upload', (req, res) => {
        try {
            const url = emojiService.saveUploadedAsset({
                filename: req.body?.filename,
                dataUrl: req.body?.dataUrl
            });
            res.json({ ok: true, url });
        } catch (err) {
            res.status(400).json({ ok: false, error: err.message });
        }
    });

    router.post('/emoji/item', (req, res) => {
        try {
            const { item, config } = emojiService.addItem({
                keyword: req.body?.keyword,
                mediaType: req.body?.mediaType,
                src: req.body?.src,
                effect: req.body?.effect,
                size: req.body?.size,
                count: req.body?.count
            });
            res.json({ ok: true, item, data: config });
        } catch (err) {
            res.status(400).json({ ok: false, error: err.message });
        }
    });

    router.put('/emoji/item/:id', (req, res) => {
        try {
            const { item, config } = emojiService.updateItem(req.params.id, {
                keyword: req.body?.keyword,
                effect: req.body?.effect,
                size: req.body?.size,
                count: req.body?.count
            });
            res.json({ ok: true, item, data: config });
        } catch (err) {
            res.status(400).json({ ok: false, error: err.message });
        }
    });

    router.delete('/emoji/item/:id', (req, res) => {
        try {
            const data = emojiService.deleteItem(req.params.id);
            res.json({ ok: true, data });
        } catch (err) {
            res.status(400).json({ ok: false, error: err.message });
        }
    });

    router.post('/emoji/test', (req, res) => {
        try {
            const item = emojiService.testTrigger({
                id: req.body?.id,
                keyword: req.body?.keyword
            }, io);
            res.json({ ok: true, item });
        } catch (err) {
            res.status(400).json({ ok: false, error: err.message });
        }
    });

    // ===== Demon Points & Predict Endpoints =====
    router.get('/predict/state', async (req, res) => {
        try {
            const snapshot = await predictService.getAdminSnapshot();
            res.json({ ok: true, data: snapshot });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    router.put('/predict/settings', (req, res) => {
        try {
            const saved = predictService.saveSettings(req.body || {}, io);
            res.json({ ok: true, settings: saved, data: predictService.getPublicState() });
        } catch (err) {
            res.status(400).json({ ok: false, error: err.message });
        }
    });

    router.post('/predict/create', async (req, res) => {
        try {
            const state = await predictService.createPrediction({
                title: req.body?.title,
                optionA: req.body?.optionA,
                optionB: req.body?.optionB,
                durationSeconds: req.body?.durationSeconds
            }, io);
            res.json({ ok: true, data: state });
        } catch (err) {
            res.status(400).json({ ok: false, error: err.message });
        }
    });

    router.post('/predict/lock', async (req, res) => {
        try {
            const state = await predictService.lockPrediction(io);
            res.json({ ok: true, data: state });
        } catch (err) {
            res.status(400).json({ ok: false, error: err.message });
        }
    });

    router.post('/predict/resolve', async (req, res) => {
        try {
            const state = await predictService.resolvePrediction(req.body?.winner, io);
            const snapshot = await predictService.getAdminSnapshot();
            res.json({ ok: true, data: snapshot, state });
        } catch (err) {
            res.status(400).json({ ok: false, error: err.message });
        }
    });

    router.post('/predict/cancel', async (req, res) => {
        try {
            await predictService.cancelPrediction(io);
            const snapshot = await predictService.getAdminSnapshot();
            res.json({ ok: true, data: snapshot });
        } catch (err) {
            res.status(400).json({ ok: false, error: err.message });
        }
    });

    router.post('/predict/hide', (req, res) => {
        const state = predictService.hidePrediction(io);
        res.json({ ok: true, data: state });
    });

    router.post('/predict/show', (req, res) => {
        const state = predictService.showPrediction(io);
        res.json({ ok: true, data: state });
    });

    router.post('/predict/giveaway', (req, res) => {
        try {
            const state = predictService.startGiveaway(req.body?.amount, io);
            res.json({ ok: true, data: state });
        } catch (err) {
            res.status(400).json({ ok: false, error: err.message });
        }
    });

    router.post('/predict/giveaway/stop', (req, res) => {
        const state = predictService.stopGiveaway(io);
        res.json({ ok: true, data: state });
    });

    router.post('/predict/session/reset', (req, res) => {
        predictService.resetSessionRewards();
        res.json({ ok: true });
    });

    router.post('/predict/viewer/adjust', async (req, res) => {
        try {
            const viewer = await predictService.adjustViewerDemon({
                channelId: req.body?.channelId,
                delta: req.body?.delta,
                setAmount: req.body?.setAmount
            }, io);
            const snapshot = await predictService.getAdminSnapshot();
            res.json({ ok: true, viewer, data: snapshot });
        } catch (err) {
            res.status(400).json({ ok: false, error: err.message });
        }
    });

    router.post('/predict/test-chat', async (req, res) => {
        try {
            const name = String(req.body?.name || 'ViewerTest').trim();
            const channelId = String(req.body?.channelId || `test_${name.toLowerCase().replace(/\s+/g, '_')}`).trim();
            const text = String(req.body?.text || '!demon').trim();
            const result = await predictService.handleChatMessage({
                channelId,
                name,
                avatar: '/admin/bell-192.png',
                text
            }, io);
            const snapshot = await predictService.getAdminSnapshot();
            res.json({ ok: true, result, data: snapshot });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // Lấy thông tin phiên bản Git hiện tại
    router.get('/version', async (req, res) => {
        try {
            const [branch, hash, info] = await Promise.all([
                runGit(['rev-parse', '--abbrev-ref', 'HEAD'], 5000),
                runGit(['rev-parse', '--short', 'HEAD'], 5000),
                runGit(['log', '-1', '--format=%s|||%ci'], 5000)
            ]);
            const [subject = '', date = ''] = info.split('|||');
            res.json({ ok: true, branch, hash, subject, date });
        } catch (err) {
            res.json({ ok: false, error: err.message });
        }
    });

    // Cập nhật phiên bản mới nhất từ GitHub (git pull --ff-only)
    router.post('/update', async (req, res) => {
        try {
            console.log('⬇️ [Update] Đang kiểm tra và tải phiên bản mới từ GitHub (git pull)...');
            const beforeHash = await runGit(['rev-parse', '--short', 'HEAD'], 5000).catch(() => '');
            const pullOut = await runGit(['pull', '--ff-only'], 30000);
            const afterHash = await runGit(['rev-parse', '--short', 'HEAD'], 5000).catch(() => beforeHash);
            const info = await runGit(['log', '-1', '--format=%s|||%ci'], 5000).catch(() => '');
            const [subject = '', date = ''] = info.split('|||');

            const updated = Boolean(beforeHash && afterHash && beforeHash !== afterHash);
            if (updated) {
                console.log(`🎉 [Update] Đã cập nhật từ ${beforeHash} -> ${afterHash}: ${subject}`);
            } else {
                console.log(`✅ [Update] Đang ở phiên bản mới nhất (${afterHash}).`);
            }

            res.json({
                ok: true,
                updated,
                beforeHash,
                hash: afterHash,
                subject,
                date,
                output: pullOut
            });
        } catch (err) {
            console.error('❌ [Update] Lỗi git pull:', err.message);
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    return router;
}

module.exports = {
    createAdminRouter,
    requireLocalhost
};
