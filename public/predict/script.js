const socket = io();

const DEMON_TOAST_MIN_MS = 5000; // Hiển thị tối thiểu 5 giây cho mỗi lệnh !demon
const DEMON_TOAST_GAP_MS = 350;  // Nhịp chuyển nhẹ giữa 2 người

const demonQueue = [];
let demonShowing = false;
let demonHideTimer = null;

let latestState = null;
let serverOffsetMs = 0;

// ===== Hàng đợi hiển thị !demon (tối thiểu 5 giây/người, KHÔNG hiện lệnh !farm) =====
function enqueueDemonLookup(payload) {
    if (!payload || !payload.name) return;

    // Nếu người này đang nằm sẵn trong hàng đợi -> cập nhật số demon mới nhất thay vì lặp
    const existing = demonQueue.find((item) => item.channelId && item.channelId === payload.channelId);
    if (existing) {
        existing.demon = payload.demon;
        existing.name = payload.name;
        if (payload.avatar) existing.avatar = payload.avatar;
    } else {
        demonQueue.push({
            channelId: payload.channelId || payload.name,
            name: payload.name,
            avatar: payload.avatar || '',
            demon: Number(payload.demon) || 0
        });
    }

    if (!demonShowing) {
        processDemonQueue();
    }
}

function processDemonQueue() {
    if (demonShowing || demonQueue.length === 0) return;
    demonShowing = true;

    const item = demonQueue.shift();
    const toastEl = document.getElementById('demon-toast');
    const avatarEl = document.getElementById('demon-toast-avatar');
    const nameEl = document.getElementById('demon-toast-name');
    const valEl = document.getElementById('demon-toast-val');

    nameEl.textContent = item.name;
    valEl.textContent = `${item.demon.toLocaleString('vi-VN')} demon`;

    if (item.avatar) {
        avatarEl.src = item.avatar;
        avatarEl.style.display = 'block';
    } else {
        avatarEl.style.display = 'none';
    }

    toastEl.classList.add('visible');

    clearTimeout(demonHideTimer);
    demonHideTimer = setTimeout(() => {
        toastEl.classList.remove('visible');
        setTimeout(() => {
            demonShowing = false;
            processDemonQueue();
        }, DEMON_TOAST_GAP_MS);
    }, DEMON_TOAST_MIN_MS);
}

// ===== Định dạng thời gian MM:SS =====
function formatMMSS(msRemaining) {
    const totalSec = Math.max(0, Math.ceil(msRemaining / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function renderRateBadge(el, rate) {
    if (!el) return;
    const hasRate = Boolean(rate && rate > 0);
    const val = hasRate ? Number(rate).toFixed(2) : '—';
    el.classList.toggle('is-empty', !hasRate);
    el.innerHTML = `
        <div class="unit-slot">
            <div class="unit-sprite-wrap"><img class="rate-unit-icon" src="assets/pit_lord.webp" alt="Pit Lord"></div>
            <span class="unit-count">1</span>
        </div>
        <span class="rate-sep">:</span>
        <div class="unit-slot">
            <div class="unit-sprite-wrap"><img class="rate-unit-icon" src="assets/demon.webp" alt="Demon"></div>
            <span class="unit-count demon-count">${val}</span>
        </div>
    `;
}

// ===== Render trạng thái Predict & Phát thưởng =====
function renderState(state) {
    latestState = state;
    if (state && state.serverTime) {
        serverOffsetMs = state.serverTime - Date.now();
    }

    renderGiveaway();
    renderPredictionCard();
}

function renderGiveaway() {
    const banner = document.getElementById('giveaway-banner');
    const textEl = document.getElementById('giveaway-text');
    const timerEl = document.getElementById('giveaway-timer');

    const g = latestState?.giveaway;
    const nowServer = Date.now() + serverOffsetMs;
    if (!g || !g.active || !g.endsAt || g.endsAt <= nowServer) {
        banner.classList.remove('visible');
        return;
    }

    const claimedText = g.claimedCount > 0 ? ` (${g.claimedCount} đã nhận)` : '';
    textEl.textContent = `Chat bất kỳ nhận +${Number(g.amount).toLocaleString('vi-VN')} demon!${claimedText}`;
    timerEl.textContent = formatMMSS(g.endsAt - nowServer);
    banner.classList.add('visible');
}

function shouldShowPredictCard() {
    const pred = latestState?.prediction;
    if (!latestState?.visible || !pred) return false;

    const cfg = latestState.settings || {};
    const nowServer = Date.now() + serverOffsetMs;

    if (pred.status === 'locked') {
        const showSec = Number(cfg.locked_show_seconds ?? 10);
        const intervalSec = Number(cfg.locked_interval_seconds ?? 30);
        if (showSec > 0 && intervalSec > showSec) {
            const anchor = pred.lockedAt || nowServer;
            const elapsedMs = Math.max(0, nowServer - anchor);
            const posMs = elapsedMs % (intervalSec * 1000);
            return posMs < showSec * 1000;
        }
        return true;
    }

    if (pred.status === 'resolved' || pred.status === 'cancelled') {
        const resultSec = Number(cfg.result_display_seconds ?? 60);
        if (resultSec > 0 && pred.resolvedAt) {
            return (nowServer - pred.resolvedAt) < resultSec * 1000;
        }
    }

    return true;
}

function syncCardVisibility() {
    const card = document.getElementById('predict-card');
    if (shouldShowPredictCard()) {
        if (!card.classList.contains('mounted')) {
            card.classList.add('mounted');
            requestAnimationFrame(() => card.classList.add('visible'));
        } else {
            card.classList.add('visible');
        }
    } else {
        card.classList.remove('visible');
        setTimeout(() => {
            if (!shouldShowPredictCard()) {
                card.classList.remove('mounted');
            }
        }, 420);
    }
}

function renderPredictionCard() {
    const pred = latestState?.prediction;
    if (!pred) {
        syncCardVisibility();
        return;
    }

    document.getElementById('predict-title').textContent = pred.title;
    document.getElementById('label-a').textContent = pred.optionA;
    document.getElementById('label-b').textContent = pred.optionB;

    renderRateBadge(document.getElementById('rate-a'), pred.rateA);
    renderRateBadge(document.getElementById('rate-b'), pred.rateB);
    document.getElementById('pool-a').textContent = `${Number(pred.poolA || 0).toLocaleString('vi-VN')} Pit Lord`;
    document.getElementById('pool-b').textContent = `${Number(pred.poolB || 0).toLocaleString('vi-VN')} Pit Lord`;
    document.getElementById('count-a').textContent = `${pred.countA || 0} người`;
    document.getElementById('count-b').textContent = `${pred.countB || 0} người`;

    const sideBoxA = document.getElementById('side-box-a');
    const sideBoxB = document.getElementById('side-box-b');
    sideBoxA.classList.remove('winner', 'loser');
    sideBoxB.classList.remove('winner', 'loser');

    if (pred.status === 'resolved' && pred.winner) {
        if (pred.winner === 'A') {
            sideBoxA.classList.add('winner');
            sideBoxB.classList.add('loser');
        } else {
            sideBoxB.classList.add('winner');
            sideBoxA.classList.add('loser');
        }
    }

    updatePredictionTimerAndFooter();
    syncCardVisibility();
}

function updatePredictionTimerAndFooter() {
    const pred = latestState?.prediction;
    if (!pred) return;

    const pill = document.getElementById('predict-status-pill');
    const footer = document.getElementById('predict-footer');
    const nowServer = Date.now() + serverOffsetMs;

    pill.className = '';
    if (pred.status === 'open') {
        pill.classList.add('status-open');
        if (pred.locksAt && pred.locksAt > nowServer) {
            pill.textContent = `ĐANG MỞ • ${formatMMSS(pred.locksAt - nowServer)}`;
        } else {
            pill.textContent = 'ĐANG MỞ';
        }
        footer.innerHTML = 'Gõ <strong>!farm A &lt;số&gt;</strong> hoặc <strong>!farm B &lt;số&gt;</strong> để farm • <strong>!demon</strong> để xem số demon farm được';
    } else if (pred.status === 'locked') {
        pill.classList.add('status-locked');
        pill.textContent = '🔒ĐÃ KHÓA SIDEZONE';
        footer.innerHTML = 'Đã chốt sổ Pit Lord! Đang chờ kết quả... • <strong>!demon</strong> để xem số demon farm được';
    } else if (pred.status === 'resolved') {
        pill.classList.add('status-resolved');
        pill.textContent = '🏆 ĐÃ FARM XONG';
        if (pred.topWinner) {
            const profitStr = Number(pred.topWinner.profit || 0).toLocaleString('vi-VN');
            footer.innerHTML = `🏆 Chúc mừng bên <strong>${escapeHtml(pred.winner)}</strong> farm demon thành công! • 👑 <strong>${escapeHtml(pred.topWinner.name)}</strong> (+${profitStr} demon)`;
        } else {
            footer.innerHTML = `🏆 Chúc mừng bên <strong>${escapeHtml(pred.winner)}</strong> farm demon thành công!`;
        }
    } else if (pred.status === 'cancelled') {
        pill.classList.add('status-cancelled');
        pill.textContent = '↩️ ĐÃ HỦY';
        footer.innerHTML = 'Sidezone bị lỗi — toàn bộ demon đã được hoàn trả.';
    }
}

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// Cập nhật đồng hồ đếm ngược & chu kỳ ẩn/hiện mỗi 1 giây
setInterval(() => {
    if (!latestState) return;
    renderGiveaway();
    if (latestState.prediction) {
        if (latestState.prediction.status === 'open') {
            updatePredictionTimerAndFooter();
        }
        syncCardVisibility();
    }
}, 1000);

// ===== Socket Events =====
socket.on('connect', () => {
    socket.emit('request_predict_init');
});

socket.on('update_predict', (state) => {
    renderState(state);
});

socket.on('predict_demon_lookup', (payload) => {
    enqueueDemonLookup(payload);
});
