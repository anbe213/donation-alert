const fs = require('fs');
const path = require('path');

const GOAL_PATH = path.join(__dirname, '../public/goal/goal.json');

const DEFAULT_SUBATHON = {
    title: '🧧 STREAM ĐẦU NĂM',
    base_hours: 8,
    elapsed_seconds: 0,
    real_start_time: '',
    max_hours: 0,
    like_minutes: 1,
    sub_minutes: 5,
    youtube_channel: '',
    sub_poll_interval_seconds: 30,
    initial_subs: 0,
    current_subs: 0,
    bonus_like_minutes: 0,
    bonus_sub_minutes: 0,
    bonus_donate_minutes: 0,
    total_donated: 0,
    guide_interval_seconds: 45,
    guide_duration_seconds: 10,
    donate_tiers: [
        { from_hours: 0, minutes: 5, per_vnd: 20000 },
        { from_hours: 12, minutes: 5, per_vnd: 50000 },
        { from_hours: 16, minutes: 5, per_vnd: 100000 }
    ]
};

let subPollerTimer = null;
let subPollerRunning = false;

function normalizeSubathon(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const tiers = Array.isArray(src.donate_tiers) && src.donate_tiers.length > 0
        ? src.donate_tiers
            .map((t) => ({
                from_hours: Math.max(0, Number(t.from_hours) || 0),
                minutes: Math.max(0, Number(t.minutes) || 0),
                per_vnd: Math.max(1, Number(t.per_vnd) || 10000)
            }))
            .sort((a, b) => a.from_hours - b.from_hours)
        : DEFAULT_SUBATHON.donate_tiers.map((t) => ({ ...t }));

    return {
        title: typeof src.title === 'string' && src.title.trim() !== '' ? src.title : DEFAULT_SUBATHON.title,
        base_hours: Math.max(0, Number(src.base_hours) || 0),
        elapsed_seconds: Math.max(0, Math.floor(Number(src.elapsed_seconds) || 0)),
        real_start_time: typeof src.real_start_time === 'string' ? src.real_start_time : '',
        max_hours: Math.max(0, Number(src.max_hours) || 0),
        like_minutes: Math.max(0, Number(src.like_minutes) || 0),
        sub_minutes: Math.max(0, Number(src.sub_minutes) || 0),
        youtube_channel: typeof src.youtube_channel === 'string' ? src.youtube_channel.trim() : '',
        sub_poll_interval_seconds: Math.max(15, Number(src.sub_poll_interval_seconds) || 30),
        initial_subs: Math.max(0, Math.floor(Number(src.initial_subs) || 0)),
        current_subs: Math.max(0, Math.floor(Number(src.current_subs) || 0)),
        bonus_like_minutes: Math.max(0, Number(src.bonus_like_minutes) || 0),
        bonus_sub_minutes: Math.max(0, Number(src.bonus_sub_minutes) || 0),
        bonus_donate_minutes: Math.max(0, Number(src.bonus_donate_minutes) || 0),
        total_donated: Math.max(0, Number(src.total_donated) || 0),
        guide_interval_seconds: src.guide_interval_seconds !== undefined && src.guide_interval_seconds !== null
            ? Math.max(0, Math.floor(Number(src.guide_interval_seconds) || 0))
            : DEFAULT_SUBATHON.guide_interval_seconds,
        guide_duration_seconds: Math.max(3, Math.floor(Number(src.guide_duration_seconds) || DEFAULT_SUBATHON.guide_duration_seconds)),
        donate_tiers: tiers
    };
}

function getGoalConfig() {
    let data = {
        mode: 'donation',
        title: 'Donation Goal',
        target: 1000000,
        current: 0,
        enemySize: 3,
        opacity: 1,
        subathon: normalizeSubathon(null)
    };

    try {
        if (fs.existsSync(GOAL_PATH)) {
            const raw = JSON.parse(fs.readFileSync(GOAL_PATH, 'utf8'));
            data = {
                mode: raw.mode === 'subathon' ? 'subathon' : 'donation',
                title: raw.title || 'Donation Goal',
                target: Number(raw.target) || 1000000,
                current: Number(raw.current) || 0,
                enemySize: Number(raw.enemySize) || 1,
                opacity: raw.opacity !== undefined && raw.opacity !== null ? Number(raw.opacity) : 1,
                subathon: normalizeSubathon(raw.subathon)
            };
        }
    } catch (e) {
        console.error('[StreamGoal] Lỗi đọc goal.json:', e.message);
    }

    return data;
}

function saveGoalConfig(config) {
    const normalized = {
        mode: config.mode === 'subathon' ? 'subathon' : 'donation',
        title: config.title || 'Donation Goal',
        target: Math.max(1, Number(config.target) || 1),
        current: Math.max(0, Number(config.current) || 0),
        enemySize: Math.max(0.5, Number(config.enemySize) || 1),
        opacity: config.opacity !== undefined && config.opacity !== null && String(config.opacity).trim() !== ''
            ? Math.min(1, Math.max(0, Number(config.opacity)))
            : 1,
        subathon: normalizeSubathon(config.subathon)
    };

    fs.writeFileSync(GOAL_PATH, JSON.stringify(normalized, null, 2), 'utf8');
    return normalized;
}

// Tính tổng số phút mục tiêu hiện tại của chế độ Subathon
function getTotalTargetMinutes(subathon) {
    const raw = (Number(subathon.base_hours) || 0) * 60
        + (Number(subathon.bonus_like_minutes) || 0)
        + (Number(subathon.bonus_sub_minutes) || 0)
        + (Number(subathon.bonus_donate_minutes) || 0);

    const maxHours = Number(subathon.max_hours) || 0;
    if (maxHours > 0) {
        return Math.min(raw, maxHours * 60);
    }
    return raw;
}

// Tìm mốc Donate (C phút / mỗi D đồng) đang áp dụng tại thời điểm totalMinutes
function getActiveDonateTier(tiers, totalMinutes) {
    const sorted = [...tiers].sort((a, b) => a.from_hours - b.from_hours);
    const totalHours = totalMinutes / 60;
    let active = sorted[0] || { from_hours: 0, minutes: 5, per_vnd: 20000 };
    for (const tier of sorted) {
        if (totalHours >= tier.from_hours) {
            active = tier;
        } else {
            break;
        }
    }
    return active;
}

// Tính số phút cộng thêm cho 1 khoản donate, tự động tách phần tiền khi vượt mốc giờ sang tỷ giá mới
function calculateDonateBonusMinutes(amountVnd, currentTotalMinutes, tiers, maxHours = 0) {
    if (!amountVnd || amountVnd <= 0) return 0;
    const sorted = [...(tiers || [])]
        .map((t) => ({
            from_hours: Math.max(0, Number(t.from_hours) || 0),
            minutes: Math.max(0, Number(t.minutes) || 0),
            per_vnd: Math.max(1, Number(t.per_vnd) || 10000)
        }))
        .sort((a, b) => a.from_hours - b.from_hours);

    if (sorted.length === 0) return 0;

    let remainingVnd = amountVnd;
    let cursorMinutes = currentTotalMinutes;
    let addedMinutes = 0;
    const maxMinutes = maxHours > 0 ? maxHours * 60 : Infinity;

    for (let guard = 0; guard < 20 && remainingVnd > 0.01 && cursorMinutes < maxMinutes; guard++) {
        // Xác định mốc hiện tại và mốc kế tiếp
        let activeIdx = 0;
        for (let i = 0; i < sorted.length; i++) {
            if (cursorMinutes / 60 >= sorted[i].from_hours) {
                activeIdx = i;
            } else {
                break;
            }
        }

        const tier = sorted[activeIdx];
        if (tier.minutes <= 0) break;

        const nextTier = sorted[activeIdx + 1];
        const nextBoundaryMinutes = nextTier ? Math.min(nextTier.from_hours * 60, maxMinutes) : maxMinutes;
        const minutesAvailableInTier = nextBoundaryMinutes - cursorMinutes;
        const fullMinutesAtThisRate = (remainingVnd / tier.per_vnd) * tier.minutes;

        if (!Number.isFinite(minutesAvailableInTier) || fullMinutesAtThisRate <= minutesAvailableInTier) {
            addedMinutes += fullMinutesAtThisRate;
            cursorMinutes += fullMinutesAtThisRate;
            remainingVnd = 0;
        } else {
            // Dùng một phần tiền để chạm đúng mốc tiếp theo, phần dư tính ở mốc mới
            const vndNeeded = (minutesAvailableInTier / tier.minutes) * tier.per_vnd;
            addedMinutes += minutesAvailableInTier;
            cursorMinutes += minutesAvailableInTier;
            remainingVnd = Math.max(0, remainingVnd - vndNeeded);
        }
    }

    return Math.round(addedMinutes * 100) / 100;
}

// Gắn thêm metadata tính sẵn khi gửi xuống OBS / Control Panel
function buildGoalPayload(config, lastEvent = null) {
    const sub = config.subathon;
    const totalMinutes = getTotalTargetMinutes(sub);
    const activeTier = getActiveDonateTier(sub.donate_tiers, totalMinutes);
    return {
        ...config,
        subathon: {
            ...sub,
            total_target_minutes: Math.round(totalMinutes * 100) / 100,
            total_target_seconds: Math.round(totalMinutes * 60),
            active_tier: activeTier
        },
        last_bonus_event: lastEvent
    };
}

function emitGoal(io, config, lastEvent = null) {
    const payload = buildGoalPayload(config, lastEvent);
    if (io) {
        io.emit('update_goal', payload);
    }
    return payload;
}

// Cộng thưởng từ Like (chỉ áp dụng khi mode === 'subathon')
function applyLikeBonus(deltaLikes, io) {
    if (!deltaLikes || deltaLikes <= 0) return null;
    const config = getGoalConfig();
    if (config.mode !== 'subathon') return null;

    const addMin = Math.round(deltaLikes * config.subathon.like_minutes * 100) / 100;
    if (addMin <= 0) return null;

    config.subathon.bonus_like_minutes = Math.round((config.subathon.bonus_like_minutes + addMin) * 100) / 100;
    const saved = saveGoalConfig(config);
    console.log(`[StreamGoal] 👍 +${deltaLikes} Like => +${addMin} phút! (Tổng mục tiêu: ${(getTotalTargetMinutes(saved.subathon) / 60).toFixed(2)} giờ)`);
    return emitGoal(io, saved, { source: 'like', delta: deltaLikes, added_minutes: addMin, label: `+${addMin}p 👍` });
}

// Cộng thưởng từ Sub YouTube (chỉ áp dụng khi mode === 'subathon')
function applySubBonus(deltaSubs, io, latestSubCount = null) {
    if (!deltaSubs || deltaSubs <= 0) return null;
    const config = getGoalConfig();
    if (config.mode !== 'subathon') return null;

    if (latestSubCount !== null) {
        config.subathon.current_subs = latestSubCount;
    } else {
        config.subathon.current_subs = (config.subathon.current_subs || 0) + deltaSubs;
    }

    const addMin = Math.round(deltaSubs * config.subathon.sub_minutes * 100) / 100;
    if (addMin > 0) {
        config.subathon.bonus_sub_minutes = Math.round((config.subathon.bonus_sub_minutes + addMin) * 100) / 100;
    }

    const saved = saveGoalConfig(config);
    console.log(`[StreamGoal] 🔔 +${deltaSubs} Sub => +${addMin} phút! (Tổng Sub: ${saved.subathon.current_subs})`);
    return emitGoal(io, saved, addMin > 0 ? { source: 'sub', delta: deltaSubs, added_minutes: addMin, label: `+${addMin}p 🔔` } : null);
}

// Xử lý Donate cho Goal (tự phân nhánh theo mode 'donation' hoặc 'subathon')
function applyDonation(amountVnd, io) {
    if (!amountVnd || amountVnd <= 0) return null;
    const config = getGoalConfig();

    if (config.mode === 'subathon') {
        const beforeMinutes = getTotalTargetMinutes(config.subathon);
        const addMin = calculateDonateBonusMinutes(
            amountVnd,
            beforeMinutes,
            config.subathon.donate_tiers,
            config.subathon.max_hours
        );
        config.subathon.total_donated = (config.subathon.total_donated || 0) + amountVnd;
        config.subathon.bonus_donate_minutes = Math.round((config.subathon.bonus_donate_minutes + addMin) * 100) / 100;
        const saved = saveGoalConfig(config);
        console.log(`[StreamGoal] 💸 Donate ${amountVnd.toLocaleString('vi-VN')}đ => +${addMin} phút! (Tổng mục tiêu: ${(getTotalTargetMinutes(saved.subathon) / 60).toFixed(2)} giờ)`);
        return emitGoal(io, saved, addMin > 0 ? { source: 'donate', amount: amountVnd, added_minutes: addMin, label: `+${addMin}p 💸` } : null);
    }

    // Chế độ Donation Goal tiêu chuẩn
    config.current = (Number(config.current) || 0) + amountVnd;
    const saved = saveGoalConfig(config);
    return emitGoal(io, saved);
}

// ===== Lấy số Subscriber kênh YouTube =====
function parseChannelInput(rawInput) {
    if (!rawInput || typeof rawInput !== 'string') return { type: 'none', value: '' };
    const trimmed = rawInput.trim();
    if (!trimmed) return { type: 'none', value: '' };

    // Channel ID chuẩn bắt đầu bằng UC (24 ký tự)
    if (/^UC[a-zA-Z0-9_-]{20,}$/.test(trimmed)) {
        return { type: 'id', value: trimmed };
    }
    const chMatch = trimmed.match(/youtube\.com\/channel\/(UC[a-zA-Z0-9_-]{20,})/i);
    if (chMatch) return { type: 'id', value: chMatch[1] };

    // Handle dạng @tenkenh hoặc URL youtube.com/@tenkenh
    if (trimmed.startsWith('@')) {
        return { type: 'handle', value: trimmed.slice(1) };
    }
    const handleMatch = trimmed.match(/youtube\.com\/@([a-zA-Z0-9._-]+)/i);
    if (handleMatch) return { type: 'handle', value: handleMatch[1] };

    return { type: 'handle', value: trimmed.replace(/^@/, '') };
}

// Parse chuỗi số sub rút gọn (vd: "1.25K", "6.76 thousand", "1,25 N", "12,345", "1.2M")
function parseCompactSubscriberCount(text) {
    if (!text) return null;
    const clean = String(text).trim().toLowerCase();
    const match = clean.match(/([0-9]+(?:[.,][0-9]+)?)\s*(thousand|million|nghìn|triệu|tr|k|n|m)?/i);
    if (!match) return null;

    let numStr = match[1];
    const unit = (match[2] || '').toLowerCase();

    if (unit) {
        numStr = numStr.replace(',', '.');
        const val = parseFloat(numStr);
        if (Number.isNaN(val)) return null;
        if (unit === 'k' || unit === 'n' || unit === 'nghìn' || unit === 'thousand') return Math.round(val * 1000);
        if (unit === 'm' || unit === 'tr' || unit === 'triệu' || unit === 'million') return Math.round(val * 1000000);
    }

    const digits = numStr.replace(/[^0-9]/g, '');
    return digits ? parseInt(digits, 10) : null;
}

async function fetchYouTubeSubscribers(rawChannelInput) {
    const parsed = parseChannelInput(rawChannelInput);
    if (parsed.type === 'none') return null;

    // 1. Ưu tiên YouTube Data API v3 (chính xác nhất)
    const apiKey = process.env.YOUTUBE_API_KEY;
    if (apiKey && apiKey.trim() !== '') {
        try {
            const queryParam = parsed.type === 'id'
                ? `id=${encodeURIComponent(parsed.value)}`
                : `forHandle=${encodeURIComponent(parsed.value)}`;
            const url = `https://www.googleapis.com/youtube/v3/channels?part=statistics&${queryParam}&key=${apiKey.trim()}`;
            const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
            if (res.ok) {
                const data = await res.json();
                const subStr = data?.items?.[0]?.statistics?.subscriberCount;
                if (subStr !== undefined) {
                    return parseInt(subStr, 10);
                }
            }
        } catch (err) {
            console.warn('[StreamGoal] Lỗi gọi YouTube API v3 (Sub), thử quét trực tiếp:', err.message);
        }
    }

    // 2. Dự phòng: Quét trang công khai của kênh YouTube
    try {
        const channelUrl = parsed.type === 'id'
            ? `https://www.youtube.com/channel/${parsed.value}`
            : `https://www.youtube.com/@${parsed.value}`;
        const res = await fetch(channelUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
                'Accept-Language': 'en-US,en;q=0.9'
            },
            signal: AbortSignal.timeout(10000)
        });
        if (!res.ok) return null;
        const html = await res.text();

        // Mẫu 1: "subscriberCountText":{"simpleText":"1.25K subscribers"}
        const m1 = html.match(/"subscriberCountText"\s*:\s*\{\s*"simpleText"\s*:\s*"([^"]+)"/);
        if (m1) {
            const count = parseCompactSubscriberCount(m1[1]);
            if (count !== null) return count;
        }
        // Mẫu 2: "accessibilityLabel":"6.76 thousand subscribers, 1.3K videos" (giao diện YouTube mới)
        const m2 = html.match(/"accessibilityLabel"\s*:\s*"([0-9.,]+\s*(?:thousand|million|nghìn|triệu|tr|k|n|m)?\s*(?:subscribers?|người đăng ký))/i);
        if (m2) {
            const count = parseCompactSubscriberCount(m2[1]);
            if (count !== null) return count;
        }
        // Mẫu 3: "content":"1.25K subscribers" trong metadataParts của YouTube
        const m3 = html.match(/"content"\s*:\s*"([0-9.,]+\s*(?:thousand|million|nghìn|triệu|tr|k|n|m)?\s*(?:subscribers?|người đăng ký))"/i);
        if (m3) {
            const count = parseCompactSubscriberCount(m3[1]);
            if (count !== null) return count;
        }
    } catch (e) {
        console.error('[StreamGoal] Lỗi quét số Sub YouTube:', e.message);
    }

    return null;
}

// ===== Poller YouTube Subscriber cho chế độ Tính Giờ Stream =====
function startSubathonServices(io) {
    if (subPollerRunning) return;
    subPollerRunning = true;

    const checkSubs = async () => {
        if (!subPollerRunning) return;
        const config = getGoalConfig();
        if (config.mode !== 'subathon' || !config.subathon.youtube_channel) return;

        const latestSubs = await fetchYouTubeSubscribers(config.subathon.youtube_channel);
        if (!subPollerRunning || latestSubs === null || latestSubs === undefined) return;

        const fresh = getGoalConfig();
        if (fresh.mode !== 'subathon') return;

        // Lần đầu tiên chưa có mốc khởi điểm -> tự gán mốc khởi điểm để không cộng nhầm sub cũ
        if (fresh.subathon.initial_subs === 0 && fresh.subathon.current_subs === 0) {
            fresh.subathon.initial_subs = latestSubs;
            fresh.subathon.current_subs = latestSubs;
            const saved = saveGoalConfig(fresh);
            console.log(`[StreamGoal] 📌 Đã tự động chốt mốc Sub khởi điểm: ${latestSubs}`);
            emitGoal(io, saved);
            return;
        }

        const prevSubs = fresh.subathon.current_subs || fresh.subathon.initial_subs || 0;
        if (latestSubs > prevSubs) {
            const delta = latestSubs - prevSubs;
            applySubBonus(delta, io, latestSubs);
        }
    };

    const scheduleNext = () => {
        if (!subPollerRunning) return;
        const cfg = getGoalConfig();
        const intervalSec = Math.max(15, Number(cfg.subathon.sub_poll_interval_seconds) || 30);
        subPollerTimer = setTimeout(async () => {
            subPollerTimer = null;
            if (!subPollerRunning) return;
            try {
                await checkSubs();
            } catch (e) {
                console.error('[StreamGoal] Lỗi quét Sub:', e.message);
            } finally {
                if (subPollerRunning) scheduleNext();
            }
        }, intervalSec * 1000);
    };

    subPollerTimer = setTimeout(async () => {
        subPollerTimer = null;
        if (!subPollerRunning) return;
        try {
            await checkSubs();
        } catch (e) {
            console.error('[StreamGoal] Lỗi quét Sub lần đầu:', e.message);
        } finally {
            if (subPollerRunning) scheduleNext();
        }
    }, 4000);
}

function stopSubathonServices() {
    subPollerRunning = false;
    if (subPollerTimer) {
        clearTimeout(subPollerTimer);
        subPollerTimer = null;
    }
}

module.exports = {
    getGoalConfig,
    saveGoalConfig,
    getTotalTargetMinutes,
    getActiveDonateTier,
    calculateDonateBonusMinutes,
    buildGoalPayload,
    emitGoal,
    applyLikeBonus,
    applySubBonus,
    applyDonation,
    fetchYouTubeSubscribers,
    parseCompactSubscriberCount,
    startSubathonServices,
    stopSubathonServices
};
