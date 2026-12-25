const fs = require('fs');
const path = require('path');
const db = require('../db/database');

const PREDICT_CONFIG_PATH = path.join(__dirname, '..', 'public/predict/predict.json');
const DEFAULT_SETTINGS = {
    locked_show_seconds: 10,
    locked_interval_seconds: 30,
    result_display_seconds: 60
};

const STARTING_DEMON = 20;
const FIRST_CHAT_BONUS = 20;
const CHAT_REWARD_AMOUNT = 5;
const CHAT_COOLDOWN_MS = 10 * 60 * 1000; // 10 phút
const GIVEAWAY_DURATION_MS = 2 * 60 * 1000; // 2 phút

// Theo dõi phiên stream hiện tại (trong bộ nhớ, reset khi bấm Reset phiên hoặc restart)
const firstChatClaimed = new Set();
const lastChatRewardAt = new Map();
const channelLocks = new Map();

// Trạng thái kèo Predict hiện tại
let currentPrediction = null; // { id, title, optionA, optionB, status: 'open'|'locked'|'resolved'|'cancelled', winner, locksAt, createdAt, topWinner }
let currentBets = []; // [{ channel_id, name, side, amount }]
let widgetVisible = false;
let lockTimer = null;
let resultAutoHideTimer = null;

function normalizeSettings(raw = {}) {
    const showSec = Math.max(0, Math.min(3600, parseInt(raw.locked_show_seconds, 10)));
    const intervalSec = Math.max(0, Math.min(3600, parseInt(raw.locked_interval_seconds, 10)));
    const resultSec = Math.max(0, Math.min(3600, parseInt(raw.result_display_seconds, 10)));
    return {
        locked_show_seconds: Number.isFinite(showSec) ? showSec : DEFAULT_SETTINGS.locked_show_seconds,
        locked_interval_seconds: Number.isFinite(intervalSec) ? intervalSec : DEFAULT_SETTINGS.locked_interval_seconds,
        result_display_seconds: Number.isFinite(resultSec) ? resultSec : DEFAULT_SETTINGS.result_display_seconds
    };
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
        `⚙️ [Predict] Đã lưu cài đặt hiển thị (khóa: ${merged.locked_show_seconds}s/${merged.locked_interval_seconds}s, kết quả: ${merged.result_display_seconds}s).`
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
    let poolA = 0;
    let poolB = 0;
    let countA = 0;
    let countB = 0;

    for (const b of bets) {
        const amt = Number(b.amount) || 0;
        if (b.side === 'A') {
            poolA += amt;
            countA += 1;
        } else if (b.side === 'B') {
            poolB += amt;
            countB += 1;
        }
    }

    const totalPool = poolA + poolB;
    const pctA = totalPool > 0 ? Math.round((poolA / totalPool) * 100) : 50;
    const pctB = totalPool > 0 ? 100 - pctA : 50;
    const rateA = poolA > 0 ? Number((totalPool / poolA).toFixed(2)) : 0;
    const rateB = poolB > 0 ? Number((totalPool / poolB).toFixed(2)) : 0;

    return {
        poolA,
        poolB,
        totalPool,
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
    const bets = await db.getPredictionBets(predId);
    const stats = computePoolStats(bets);
    const winPool = side === 'A' ? stats.poolA : stats.poolB;
    const totalPool = stats.totalPool;

    let topWinner = null;

    if (winPool === 0) {
        // Không ai chọn bên thắng -> hoàn lại toàn bộ điểm cho người đã đặt
        for (const bet of bets) {
            await db.addViewerDemon(bet.channel_id, bet.amount);
        }
        console.log(`🏆 [Predict] Kèo #${predId} kết thúc (Bên ${side} thắng) — Không có ai chọn bên ${side}, đã hoàn điểm cho tất cả.`);
    } else {
        for (const bet of bets) {
            if (bet.side !== side) continue;
            const payout = Math.max(bet.amount, Math.floor((bet.amount / winPool) * totalPool));
            await db.addViewerDemon(bet.channel_id, payout);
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
        console.log(`🏆 [Predict] Kèo #${predId} kết thúc — Bên ${side} thắng! Tổng quỹ: ${totalPool} demon.`);
    }

    currentPrediction.status = 'resolved';
    currentPrediction.winner = side;
    currentPrediction.locksAt = null;
    currentPrediction.resolvedAt = Date.now();
    currentPrediction.topWinner = topWinner;
    currentBets = bets;
    await db.updatePredictionStatus(predId, 'resolved', side);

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
    const bets = await db.getPredictionBets(predId);
    for (const bet of bets) {
        await db.addViewerDemon(bet.channel_id, bet.amount);
    }

    currentPrediction.status = 'cancelled';
    currentPrediction.winner = null;
    currentPrediction.locksAt = null;
    currentPrediction.resolvedAt = Date.now();
    currentPrediction.topWinner = null;
    currentBets = bets;
    await db.updatePredictionStatus(predId, 'cancelled', null);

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

    return runWithChannelLock(safeChannelId, async () => {
        // 1. Tạo hoặc cập nhật viewer (mặc định người mới có 20 demon)
        let viewer = await db.ensureViewer(safeChannelId, safeName, avatar, STARTING_DEMON);
        let earnedTotal = 0;

        // 2. Thưởng chat đầu phiên (+20 demon) hoặc cooldown 10 phút (+5 demon)
        if (!firstChatClaimed.has(safeChannelId)) {
            firstChatClaimed.add(safeChannelId);
            lastChatRewardAt.set(safeChannelId, nowMs);
            viewer = await db.addViewerDemon(safeChannelId, FIRST_CHAT_BONUS);
            earnedTotal += FIRST_CHAT_BONUS;
        } else {
            const lastAt = lastChatRewardAt.get(safeChannelId) || 0;
            if (nowMs - lastAt >= CHAT_COOLDOWN_MS) {
                lastChatRewardAt.set(safeChannelId, nowMs);
                viewer = await db.addViewerDemon(safeChannelId, CHAT_REWARD_AMOUNT);
                earnedTotal += CHAT_REWARD_AMOUNT;
            }
        }

        // 3. Thưởng sự kiện Phát thưởng 2 phút (giới hạn 1 lần/viewer)
        let claimedGiveaway = false;
        if (giveaway.active && giveaway.endsAt && nowMs <= giveaway.endsAt && !giveaway.claimedIds.has(safeChannelId)) {
            giveaway.claimedIds.add(safeChannelId);
            viewer = await db.addViewerDemon(safeChannelId, giveaway.amount);
            earnedTotal += giveaway.amount;
            claimedGiveaway = true;
            emitState(io);
        }

        // 4. Lệnh !demon -> chỉ phát thông báo tra cứu điểm lên hàng đợi phía trên bảng Predict
        if (/^!demon(?:\s|$)/i.test(cleanText)) {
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
                    return { action: 'bet_rejected_opposite', viewer, earnedTotal, claimedGiveaway };
                }

                const deducted = await db.deductViewerDemonAtomic(safeChannelId, amount);
                if (!deducted) {
                    console.log(`⚠️ [Predict] ${viewer.name} không đủ demon để farm ${amount} (hiện có ${viewer.demon}).`);
                    return { action: 'bet_rejected_balance', viewer, earnedTotal, claimedGiveaway };
                }

                await db.upsertPredictionBet(currentPrediction.id, safeChannelId, viewer.name, side, amount);
                currentBets = await db.getPredictionBets(currentPrediction.id);
                viewer = await db.getViewer(safeChannelId);

                console.log(`🎲 [Predict] ${viewer.name} vừa !farm ${side} ${amount} demon (còn ${viewer.demon}).`);
                emitState(io);
                return { action: 'bet_placed', side, amount, viewer, earnedTotal, claimedGiveaway };
            }
        }

        return { action: 'chat', viewer, earnedTotal, claimedGiveaway };
    });
}

async function adjustViewerDemon({ channelId, delta, setAmount }) {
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

    console.log(`🛠️ [Demon] Admin chỉnh điểm ${updated.name}: ${oldDemon} → ${updated.demon} demon.`);
    return updated;
}

async function getAdminSnapshot() {
    const leaderboard = await db.getTopViewers(100);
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
    restoreActivePrediction,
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
