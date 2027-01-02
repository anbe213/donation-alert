const fs = require('fs');
const path = require('path');
const db = require('../db/database');

const PREDICT_CONFIG_PATH = path.join(__dirname, '..', 'public/predict/predict.json');
const DEFAULT_SETTINGS = {
    locked_show_seconds: 10,
    locked_interval_seconds: 30,
    result_display_seconds: 60,
    starting_demon: 20,
    first_chat_bonus: 20,
    chat_reward_amount: 5,
    chat_cooldown_minutes: 10,
    show_leaderboard: true,
    open_opacity: 1
};

const STARTING_DEMON = 20;
const FIRST_CHAT_BONUS = 20;
const CHAT_REWARD_AMOUNT = 5;
const CHAT_COOLDOWN_MS = 10 * 60 * 1000; // 10 phút
const GIVEAWAY_DURATION_MS = 2 * 60 * 1000; // 2 phút
const SEED_POOL_PER_SIDE = 50; // Quỹ khởi đầu của hệ thống: 50 demon mỗi bên A & B
const PREDICT_FEE_RATE = 0.10; // Phí 10% trên toàn bộ tổng quỹ (nhận về 90% tổng quỹ)

// Danh sách bot chat phổ biến (không cộng điểm, không lên bảng xếp hạng)
const IGNORED_BOT_NAMES = [
    'nightbot',
    'streamelements',
    'streamlabs',
    'moobot',
    'fossabot',
    'wizebot',
    'soundalerts',
    'botrix',
    'cloudbot',
    'restreambot',
    'kofistreambot',
    'streamstickers'
];
const IGNORED_BOT_SET = new Set(IGNORED_BOT_NAMES);

function isBotViewer(name) {
    const clean = String(name || '').trim().replace(/^@+/, '').toLowerCase();
    return Boolean(clean && IGNORED_BOT_SET.has(clean));
}

// Theo dõi phiên stream hiện tại (trong bộ nhớ, reset khi bấm Reset phiên hoặc restart)
const firstChatClaimed = new Set();
const lastChatRewardAt = new Map();
const channelLocks = new Map();

// Trạng thái kèo Predict hiện tại
let currentPrediction = null; // { id, title, optionA, optionB, status: 'open'|'locked'|'resolved'|'cancelled', winner, locksAt, createdAt, topWinner }
let currentBets = []; // [{ channel_id, name, side, amount }]
let cachedTop5 = []; // Top 5 viewer có số demon cao nhất cho OBS leaderboard
let widgetVisible = false;
let lockTimer = null;
let resultAutoHideTimer = null;

function parseBoundedInt(val, fallback, min, max) {
    const n = parseInt(val, 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
}

function normalizeSettings(raw = {}) {
    const rawOp = raw.open_opacity !== undefined && raw.open_opacity !== null
        ? Number(raw.open_opacity)
        : DEFAULT_SETTINGS.open_opacity;
    const openOpacity = Number.isFinite(rawOp)
        ? Math.min(1, Math.max(0.1, Number(rawOp.toFixed(2))))
        : DEFAULT_SETTINGS.open_opacity;
    return {
        locked_show_seconds: parseBoundedInt(raw.locked_show_seconds, DEFAULT_SETTINGS.locked_show_seconds, 0, 3600),
        locked_interval_seconds: parseBoundedInt(raw.locked_interval_seconds, DEFAULT_SETTINGS.locked_interval_seconds, 0, 3600),
        result_display_seconds: parseBoundedInt(raw.result_display_seconds, DEFAULT_SETTINGS.result_display_seconds, 0, 3600),
        starting_demon: parseBoundedInt(raw.starting_demon, DEFAULT_SETTINGS.starting_demon, 0, 1000000),
        first_chat_bonus: parseBoundedInt(raw.first_chat_bonus, DEFAULT_SETTINGS.first_chat_bonus, 0, 1000000),
        chat_reward_amount: parseBoundedInt(raw.chat_reward_amount, DEFAULT_SETTINGS.chat_reward_amount, 0, 1000000),
        chat_cooldown_minutes: parseBoundedInt(raw.chat_cooldown_minutes, DEFAULT_SETTINGS.chat_cooldown_minutes, 1, 1440),
        show_leaderboard: raw.show_leaderboard !== false,
        open_opacity: openOpacity
    };
}

async function refreshTop5() {
    try {
        const rows = await db.getTopViewers(20);
        cachedTop5 = rows
            .filter((r) => !isBotViewer(r.name))
            .slice(0, 5)
            .map((r) => ({
                channel_id: r.channel_id,
                name: r.name,
                avatar: r.avatar || '',
                demon: Number(r.demon) || 0
            }));
    } catch (e) {
        console.warn('[Predict] Lỗi tải Top 5 Demon:', e.message);
    }
    return cachedTop5;
}

function getSettings() {
    try {
        if (fs.existsSync(PREDICT_CONFIG_PATH)) {
            const parsed = JSON.parse(fs.readFileSync(PREDICT_CONFIG_PATH, 'utf8'));
            return normalizeSettings(parsed);
        }
    } catch (e) {
        console.warn('[Predict] Lỗi đọc predict.json:', e.message);
    }
    return { ...DEFAULT_SETTINGS };
}

function saveSettings(partial, io) {
    const merged = normalizeSettings({ ...getSettings(), ...(partial || {}) });
    fs.writeFileSync(PREDICT_CONFIG_PATH, JSON.stringify(merged, null, 2), 'utf8');
    console.log(
        `⚙️ [Predict] Đã lưu cài đặt (khóa: ${merged.locked_show_seconds}s/${merged.locked_interval_seconds}s, kết quả: ${merged.result_display_seconds}s | mới: ${merged.starting_demon}, đầu phiên: +${merged.first_chat_bonus}, chat: +${merged.chat_reward_amount}/${merged.chat_cooldown_minutes}p).`
    );
    emitState(io);
    return merged;
}

function clearResultAutoHideTimer() {
    if (resultAutoHideTimer) {
        clearTimeout(resultAutoHideTimer);
        resultAutoHideTimer = null;
    }
}

function scheduleResultAutoHide(io) {
    clearResultAutoHideTimer();
    const { result_display_seconds } = getSettings();
    if (result_display_seconds <= 0) return;

    const targetId = currentPrediction?.id;
    resultAutoHideTimer = setTimeout(() => {
        resultAutoHideTimer = null;
        if (
            currentPrediction
            && currentPrediction.id === targetId
            && (currentPrediction.status === 'resolved' || currentPrediction.status === 'cancelled')
        ) {
            widgetVisible = false;
            console.log(`👁️ [Predict] Đã hết ${result_display_seconds}s hiển thị kết quả — tự động ẩn bảng Predict.`);
            emitState(io);
        }
    }, result_display_seconds * 1000);
}

// Trạng thái Phát thưởng 2 phút
let giveaway = {
    active: false,
    amount: 0,
    startedAt: null,
    endsAt: null,
    claimedIds: new Set(),
    timer: null
};

// Tuần tự hóa xử lý theo từng channelId để chống race condition khi 1 viewer nhắn nhiều dòng liên tiếp
function runWithChannelLock(channelId, fn) {
    const prev = channelLocks.get(channelId) || Promise.resolve();
    const next = prev.then(fn, fn);
    const cleanup = next.finally(() => {
        if (channelLocks.get(channelId) === cleanup) {
            channelLocks.delete(channelId);
        }
    });
    channelLocks.set(channelId, cleanup);
    return next;
}

function clearLockTimer() {
    if (lockTimer) {
        clearTimeout(lockTimer);
        lockTimer = null;
    }
}

function clearGiveawayTimer() {
    if (giveaway.timer) {
        clearTimeout(giveaway.timer);
        giveaway.timer = null;
    }
}

function computePoolStats(bets = currentBets) {
    let userPoolA = 0;
    let userPoolB = 0;
    let countA = 0;
    let countB = 0;

    for (const b of bets) {
        const amt = Number(b.amount) || 0;
        if (b.side === 'A') {
            userPoolA += amt;
            countA += 1;
        } else if (b.side === 'B') {
            userPoolB += amt;
            countB += 1;
        }
    }

    const poolA = SEED_POOL_PER_SIDE + userPoolA;
    const poolB = SEED_POOL_PER_SIDE + userPoolB;
    const totalPool = poolA + poolB;
    const netTotalPool = totalPool * (1 - PREDICT_FEE_RATE);
    const pctA = totalPool > 0 ? Math.round((poolA / totalPool) * 100) : 50;
    const pctB = totalPool > 0 ? 100 - pctA : 50;
    const rateA = poolA > 0 ? Math.max(1, Number((netTotalPool / poolA).toFixed(2))) : 0;
    const rateB = poolB > 0 ? Math.max(1, Number((netTotalPool / poolB).toFixed(2))) : 0;

    return {
        poolA,
        poolB,
        userPoolA,
        userPoolB,
        seedPoolPerSide: SEED_POOL_PER_SIDE,
        feeRate: PREDICT_FEE_RATE,
        totalPool,
        netTotalPool,
        countA,
        countB,
        pctA,
        pctB,
        rateA,
        rateB
    };
}

function getPublicState() {
    const now = Date.now();
    const stats = computePoolStats(currentBets);
    const activeGiveaway = giveaway.active && giveaway.endsAt && giveaway.endsAt > now;

    return {
        visible: widgetVisible,
        serverTime: now,
        settings: getSettings(),
        top5: cachedTop5,
        prediction: currentPrediction
            ? {
                id: currentPrediction.id,
                title: currentPrediction.title,
                optionA: currentPrediction.optionA,
                optionB: currentPrediction.optionB,
                status: currentPrediction.status,
                winner: currentPrediction.winner || null,
                locksAt: currentPrediction.locksAt || null,
                lockedAt: currentPrediction.lockedAt || null,
                resolvedAt: currentPrediction.resolvedAt || null,
                topWinner: currentPrediction.topWinner || null,
                ...stats
            }
            : null,
        giveaway: activeGiveaway
            ? {
                active: true,
                amount: giveaway.amount,
                endsAt: giveaway.endsAt,
                claimedCount: giveaway.claimedIds.size
            }
            : {
                active: false,
                amount: 0,
                endsAt: null,
                claimedCount: 0
            }
    };
}

function emitState(io) {
    if (!io) return;
    io.emit('update_predict', getPublicState());
}

async function restoreActivePrediction() {
    try {
        const removedBots = await db.deleteViewersByNormalizedNames(IGNORED_BOT_NAMES);
        if (removedBots > 0) {
            console.log(`🤖 [Predict] Đã tự động xóa ${removedBots} tài khoản bot khỏi bảng điểm Demon.`);
        }
        await refreshTop5();
        const row = await db.getActivePredictionRow();
        if (!row) return;
        currentPrediction = {
            id: row.id,
            title: row.title,
            optionA: row.option_a,
            optionB: row.option_b,
            status: row.status,
            winner: row.winner || null,
            locksAt: null,
            lockedAt: row.status === 'locked' ? Date.now() : null,
            resolvedAt: null,
            topWinner: null
        };
        currentBets = await db.getPredictionBets(row.id);
        widgetVisible = true;
        console.log(`🎲 [Predict] Đã khôi phục kèo #${row.id} (${row.status}): ${row.title}`);
    } catch (e) {
        console.warn('[Predict] Không thể khôi phục kèo cũ:', e.message);
    }
}

async function createPrediction({ title, optionA, optionB, durationSeconds = 120 }, io) {
    const cleanTitle = String(title || '').trim();
    const cleanA = String(optionA || '').trim();
    const cleanB = String(optionB || '').trim();

    if (!cleanTitle || !cleanA || !cleanB) {
        throw new Error('Vui lòng nhập đầy đủ Câu hỏi kèo, Lựa chọn A và Lựa chọn B.');
    }

    if (currentPrediction && (currentPrediction.status === 'open' || currentPrediction.status === 'locked')) {
        throw new Error('Đang có kèo chưa kết thúc. Hãy chốt kết quả hoặc hủy hoàn điểm trước khi tạo kèo mới.');
    }

    clearLockTimer();
    clearResultAutoHideTimer();
    const row = await db.createPredictionRow({
        title: cleanTitle,
        optionA: cleanA,
        optionB: cleanB
    });

    const durSec = Math.max(0, Math.min(3600, parseInt(durationSeconds, 10) || 0));
    const locksAt = durSec > 0 ? Date.now() + durSec * 1000 : null;

    currentPrediction = {
        id: row.id,
        title: cleanTitle,
        optionA: cleanA,
        optionB: cleanB,
        status: 'open',
        winner: null,
        locksAt,
        topWinner: null
    };
    currentBets = [];
    widgetVisible = true;

    if (locksAt) {
        lockTimer = setTimeout(() => {
            lockPrediction(io).catch((err) => console.error('[Predict] Lỗi tự động khóa kèo:', err.message));
        }, durSec * 1000);
    }

    console.log(`🎲 [Predict] Đã mở kèo #${row.id}: "${cleanTitle}" (A: ${cleanA} | B: ${cleanB})`);
    emitState(io);
    return getPublicState();
}

async function lockPrediction(io) {
    if (!currentPrediction || currentPrediction.status !== 'open') {
        return getPublicState();
    }
    clearLockTimer();
    currentPrediction.status = 'locked';
    currentPrediction.locksAt = null;
    currentPrediction.lockedAt = Date.now();
    await db.updatePredictionStatus(currentPrediction.id, 'locked', null);
    console.log(`🔒 [Predict] Đã khóa farm kèo #${currentPrediction.id}: "${currentPrediction.title}"`);
    emitState(io);
    return getPublicState();
}

async function resolvePrediction(winnerSide, io) {
    const side = String(winnerSide || '').toUpperCase();
    if (side !== 'A' && side !== 'B') {
        throw new Error('Bên thắng phải là A hoặc B.');
    }
    if (!currentPrediction || (currentPrediction.status !== 'open' && currentPrediction.status !== 'locked')) {
        throw new Error('Không có kèo nào đang mở hoặc đang khóa để chốt kết quả.');
    }

    clearLockTimer();
    const predId = currentPrediction.id;
    // Chốt trạng thái NGAY lập tức trước mọi lệnh await để chặn triệt để double-click trả thưởng 2 lần
    currentPrediction.status = 'resolved';
    currentPrediction.winner = side;
    currentPrediction.locksAt = null;
    currentPrediction.resolvedAt = Date.now();

    const transitioned = await db.updatePredictionStatus(predId, 'resolved', side);
    if (!transitioned) {
        throw new Error('Kèo này đã được chốt hoặc hủy trước đó.');
    }

    const bets = await db.getPredictionBets(predId);
    const stats = computePoolStats(bets);
    const winPool = side === 'A' ? stats.poolA : stats.poolB;
    const totalPool = stats.totalPool;
    const netTotalPool = stats.netTotalPool;

    let topWinner = null;

    for (const bet of bets) {
        if (bet.side !== side) continue;
        const payout = winPool > 0
            ? Math.max(bet.amount, Math.floor((bet.amount / winPool) * netTotalPool))
            : bet.amount;
        if (payout > 0) {
            await db.addViewerDemon(bet.channel_id, payout);
        }
        const profit = payout - bet.amount;
        if (!topWinner || payout > topWinner.payout) {
            topWinner = {
                name: bet.name,
                bet: bet.amount,
                payout,
                profit
            };
        }
    }
    console.log(`🏆 [Predict] Kèo #${predId} kết thúc — Bên ${side} thắng! Tổng quỹ: ${totalPool} demon (chia sau 10% phí: ${Math.floor(netTotalPool)} demon).`);

    currentPrediction.topWinner = topWinner;
    currentBets = bets;
    await refreshTop5();

    scheduleResultAutoHide(io);
    emitState(io);
    return getPublicState();
}

async function cancelPrediction(io) {
    if (!currentPrediction || (currentPrediction.status !== 'open' && currentPrediction.status !== 'locked')) {
        throw new Error('Không có kèo đang hoạt động để hủy.');
    }

    clearLockTimer();
    const predId = currentPrediction.id;
    currentPrediction.status = 'cancelled';
    currentPrediction.winner = null;
    currentPrediction.locksAt = null;
    currentPrediction.resolvedAt = Date.now();
    currentPrediction.topWinner = null;

    const transitioned = await db.updatePredictionStatus(predId, 'cancelled', null);
    if (!transitioned) {
        throw new Error('Kèo này đã được chốt hoặc hủy trước đó.');
    }

    const bets = await db.getPredictionBets(predId);
    for (const bet of bets) {
        await db.addViewerDemon(bet.channel_id, bet.amount);
    }

    currentBets = bets;
    await refreshTop5();

    console.log(`↩️ [Predict] Đã hủy kèo #${predId} và hoàn trả điểm cho ${bets.length} người xem.`);
    scheduleResultAutoHide(io);
    emitState(io);
    return getPublicState();
}

function hidePrediction(io) {
    clearResultAutoHideTimer();
    widgetVisible = false;
    if (currentPrediction && (currentPrediction.status === 'resolved' || currentPrediction.status === 'cancelled')) {
        currentPrediction = null;
        currentBets = [];
    }
    emitState(io);
    return getPublicState();
}

function showPrediction(io) {
    if (currentPrediction) {
        widgetVisible = true;
    }
    emitState(io);
    return getPublicState();
}

function startGiveaway(amount, io) {
    const amt = Math.trunc(Number(amount) || 0);
    if (amt <= 0) {
        throw new Error('Số demon phát thưởng phải lớn hơn 0.');
    }

    clearGiveawayTimer();
    const now = Date.now();
    giveaway = {
        active: true,
        amount: amt,
        startedAt: now,
        endsAt: now + GIVEAWAY_DURATION_MS,
        claimedIds: new Set(),
        timer: setTimeout(() => {
            const totalClaimed = giveaway.claimedIds.size;
            giveaway.active = false;
            giveaway.endsAt = null;
            giveaway.timer = null;
            console.log(`🎁 [Phát thưởng] Đã kết thúc đợt phát +${amt} demon (${totalClaimed} người nhận).`);
            emitState(io);
        }, GIVEAWAY_DURATION_MS)
    };

    console.log(`🎁 [Phát thưởng] Đã mở phát thưởng +${amt} demon trong 2 phút! Viewer chat bất kỳ để nhận.`);
    emitState(io);
    return getPublicState();
}

function stopGiveaway(io) {
    clearGiveawayTimer();
    giveaway.active = false;
    giveaway.endsAt = null;
    emitState(io);
    return getPublicState();
}

function resetSessionRewards() {
    firstChatClaimed.clear();
    lastChatRewardAt.clear();
    console.log('🔄 [Predict] Đã reset bộ đếm thưởng chat đầu phiên & cooldown 10 phút.');
}

async function handleChatMessage({ channelId, name, avatar = '', text = '' }, io, nowMs = Date.now()) {
    const safeChannelId = String(channelId || '').trim();
    const safeName = String(name || safeChannelId).trim();
    const cleanText = String(text || '').trim();
    if (!safeChannelId || !safeName) return null;
    if (isBotViewer(safeName)) return null;

    return runWithChannelLock(safeChannelId, async () => {
        const cfg = getSettings();
        const startDemon = cfg.starting_demon;
        const firstBonus = cfg.first_chat_bonus;
        const chatReward = cfg.chat_reward_amount;
        const cooldownMs = Math.max(1, cfg.chat_cooldown_minutes) * 60 * 1000;

        // 1. Tạo hoặc cập nhật viewer (điểm khởi đầu theo cấu hình)
        let viewer = await db.ensureViewer(safeChannelId, safeName, avatar, startDemon);
        let earnedTotal = 0;
        let balanceChanged = Boolean(viewer.isNew);

        // 2. Thưởng chat đầu phiên hoặc theo chu kỳ cooldown (phút)
        if (!firstChatClaimed.has(safeChannelId)) {
            firstChatClaimed.add(safeChannelId);
            lastChatRewardAt.set(safeChannelId, nowMs);
            if (firstBonus > 0) {
                viewer = await db.addViewerDemon(safeChannelId, firstBonus);
                earnedTotal += firstBonus;
                balanceChanged = true;
            }
        } else {
            const lastAt = lastChatRewardAt.get(safeChannelId) || 0;
            if (nowMs - lastAt >= cooldownMs) {
                lastChatRewardAt.set(safeChannelId, nowMs);
                if (chatReward > 0) {
                    viewer = await db.addViewerDemon(safeChannelId, chatReward);
                    earnedTotal += chatReward;
                    balanceChanged = true;
                }
            }
        }

        // 3. Thưởng sự kiện Phát thưởng 2 phút (giới hạn 1 lần/viewer)
        let claimedGiveaway = false;
        if (giveaway.active && giveaway.endsAt && nowMs <= giveaway.endsAt && !giveaway.claimedIds.has(safeChannelId)) {
            giveaway.claimedIds.add(safeChannelId);
            viewer = await db.addViewerDemon(safeChannelId, giveaway.amount);
            earnedTotal += giveaway.amount;
            balanceChanged = true;
            claimedGiveaway = true;
        }

        // 4. Lệnh !demon -> chỉ phát thông báo tra cứu điểm lên hàng đợi phía trên bảng Predict
        if (/^!demon(?:\s|$)/i.test(cleanText)) {
            if (balanceChanged) {
                await refreshTop5();
                emitState(io);
            }
            const lookupPayload = {
                channelId: safeChannelId,
                name: viewer.name,
                avatar: viewer.avatar || avatar || '',
                demon: viewer.demon,
                timestamp: nowMs
            };
            if (io) {
                io.emit('predict_demon_lookup', lookupPayload);
            }
            console.log(`😈 [Demon] ${viewer.name} kiểm tra điểm: ${viewer.demon} demon`);
            return { action: 'demon_lookup', viewer, earnedTotal, claimedGiveaway };
        }

        // 5. Lệnh !farm A <số|all> hoặc !farm B <số|all> -> tham gia farm (KHÔNG phát thông báo lên hàng đợi)
        const farmMatch = cleanText.match(/^!farm\s+([ab])\s+(\d+|all)(?:\s|$)/i);
        if (farmMatch && currentPrediction && currentPrediction.status === 'open') {
            const side = farmMatch[1].toUpperCase();
            const rawAmt = farmMatch[2].toLowerCase();
            const amount = rawAmt === 'all' ? viewer.demon : parseInt(rawAmt, 10);

            if (amount > 0) {
                const existingBet = await db.getViewerBet(currentPrediction.id, safeChannelId);
                if (existingBet && existingBet.side !== side) {
                    console.log(`⚠️ [Predict] ${viewer.name} đã farm bên ${existingBet.side}, không thể đổi sang bên ${side}.`);
                    if (balanceChanged) {
                        await refreshTop5();
                        emitState(io);
                    }
                    return { action: 'bet_rejected_opposite', viewer, earnedTotal, claimedGiveaway };
                }

                const deducted = await db.deductViewerDemonAtomic(safeChannelId, amount);
                if (!deducted) {
                    console.log(`⚠️ [Predict] ${viewer.name} không đủ demon để farm ${amount} (hiện có ${viewer.demon}).`);
                    if (balanceChanged) {
                        await refreshTop5();
                        emitState(io);
                    }
                    return { action: 'bet_rejected_balance', viewer, earnedTotal, claimedGiveaway };
                }

                await db.upsertPredictionBet(currentPrediction.id, safeChannelId, viewer.name, side, amount);
                currentBets = await db.getPredictionBets(currentPrediction.id);
                viewer = await db.getViewer(safeChannelId);
                await refreshTop5();

                console.log(`🎲 [Predict] ${viewer.name} vừa !farm ${side} ${amount} demon (còn ${viewer.demon}).`);
                emitState(io);
                return { action: 'bet_placed', side, amount, viewer, earnedTotal, claimedGiveaway };
            }
        }

        if (balanceChanged || claimedGiveaway) {
            await refreshTop5();
            emitState(io);
        }

        return { action: 'chat', viewer, earnedTotal, claimedGiveaway };
    });
}

async function adjustViewerDemon({ channelId, delta, setAmount }, io = null) {
    const safeId = String(channelId || '').trim();
    if (!safeId) {
        throw new Error('Thiếu channelId của viewer.');
    }
    const existing = await db.getViewer(safeId);
    if (!existing) {
        throw new Error('Không tìm thấy viewer này trong danh sách.');
    }

    const oldDemon = existing.demon;
    let updated;
    if (setAmount !== undefined && setAmount !== null && setAmount !== '') {
        const target = Math.max(0, Math.trunc(Number(setAmount)));
        if (!Number.isFinite(target)) {
            throw new Error('Số demon cần đặt không hợp lệ.');
        }
        updated = await db.setViewerDemon(safeId, target);
    } else {
        const d = Math.trunc(Number(delta));
        if (!Number.isFinite(d) || d === 0) {
            throw new Error('Số demon tăng/giảm phải khác 0.');
        }
        updated = await db.addViewerDemon(safeId, d);
    }

    await refreshTop5();
    emitState(io);
    console.log(`🛠️ [Demon] Admin chỉnh điểm ${updated.name}: ${oldDemon} → ${updated.demon} demon.`);
    return updated;
}

async function getAdminSnapshot() {
    const rows = await db.getTopViewers(100);
    const leaderboard = rows.filter((r) => !isBotViewer(r.name));
    cachedTop5 = leaderboard.slice(0, 5).map((r) => ({
        channel_id: r.channel_id,
        name: r.name,
        avatar: r.avatar || '',
        demon: Number(r.demon) || 0
    }));
    return {
        ...getPublicState(),
        leaderboard
    };
}

module.exports = {
    STARTING_DEMON,
    FIRST_CHAT_BONUS,
    CHAT_REWARD_AMOUNT,
    CHAT_COOLDOWN_MS,
    GIVEAWAY_DURATION_MS,
    SEED_POOL_PER_SIDE,
    PREDICT_FEE_RATE,
    restoreActivePrediction,
    refreshTop5,
    getSettings,
    saveSettings,
    getPublicState,
    getAdminSnapshot,
    createPrediction,
    lockPrediction,
    resolvePrediction,
    cancelPrediction,
    hidePrediction,
    showPrediction,
    startGiveaway,
    stopGiveaway,
    resetSessionRewards,
    adjustViewerDemon,
    handleChatMessage
};
