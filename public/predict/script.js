const socket = io();

const DEMON_TOAST_MIN_MS = 5000; // Hiển thị tối thiểu 5 giây cho mỗi lệnh !demon
const DEMON_TOAST_LEAVE_MS = 320;
const MAX_VISIBLE_TOASTS = 3;    // Hiện đồng thời tối đa 3 thanh popup chồng nhau, nhiều hơn sẽ vào hàng đợi

const urlParams = new URLSearchParams(window.location.search);
const onlyMode = (urlParams.get('only') || '').toLowerCase(); // '' | 'leaderboard' | 'predict'
if (onlyMode === 'leaderboard') {
    const stageEl = document.getElementById('predict-stage');
    if (stageEl) stageEl.style.display = 'none';
} else if (onlyMode === 'predict') {
    const lbEl = document.getElementById('top5-leaderboard');
    if (lbEl) lbEl.style.display = 'none';
}

const demonQueue = [];
const activeToasts = []; // [{ channelId, el, valEl, nameEl }]

let latestState = null;
let serverOffsetMs = 0;

// ===== Ngăn xếp tối đa 3 thông báo !demon chồng nhau + hàng đợi (KHÔNG hiện lệnh !farm) =====
function enqueueDemonLookup(payload) {
    if (!payload || !payload.name || onlyMode === 'leaderboard') return;

    const cid = payload.channelId || payload.name;
    const demonNum = Number(payload.demon) || 0;

    // 1. Nếu người này đang hiện sẵn trên màn hình -> cập nhật số demon tại chỗ
    const active = activeToasts.find((t) => t.channelId === cid);
    if (active) {
        active.nameEl.textContent = payload.name;
        active.valEl.textContent = `${demonNum.toLocaleString('vi-VN')} demon`;
        return;
    }

    // 2. Nếu người này đang chờ trong hàng đợi -> cập nhật số demon mới nhất
    const queued = demonQueue.find((item) => item.channelId === cid);
    if (queued) {
        queued.demon = demonNum;
        queued.name = payload.name;
        if (payload.avatar) queued.avatar = payload.avatar;
    } else {
        demonQueue.push({
            channelId: cid,
            name: payload.name,
            avatar: payload.avatar || '',
            demon: demonNum
        });
    }

    drainDemonQueue();
}

function drainDemonQueue() {
    const stackEl = document.getElementById('demon-toast-stack');
    if (!stackEl) return;

    while (activeToasts.length < MAX_VISIBLE_TOASTS && demonQueue.length > 0) {
        const item = demonQueue.shift();

        const el = document.createElement('div');
        el.className = 'demon-toast-item';

        if (item.avatar) {
            const img = document.createElement('img');
            img.className = 'demon-toast-avatar';
            img.src = item.avatar;
            img.alt = '';
            el.appendChild(img);
        }

        const icon = document.createElement('span');
        icon.className = 'demon-toast-icon';
        icon.textContent = '😈';

        const nameEl = document.createElement('span');
        nameEl.className = 'demon-toast-name';
        nameEl.textContent = item.name;

        const sep = document.createElement('span');
        sep.className = 'demon-toast-sep';
        sep.textContent = 'hiện có';

        const valEl = document.createElement('span');
        valEl.className = 'demon-toast-val';
        valEl.textContent = `${item.demon.toLocaleString('vi-VN')} demon`;

        el.append(icon, nameEl, sep, valEl);
        stackEl.appendChild(el);

        const entry = { channelId: item.channelId, el, nameEl, valEl };
        activeToasts.push(entry);

        requestAnimationFrame(() => el.classList.add('visible'));

        setTimeout(() => {
            el.classList.remove('visible');
            setTimeout(() => {
                el.remove();
                const idx = activeToasts.indexOf(entry);
                if (idx !== -1) activeToasts.splice(idx, 1);
                drainDemonQueue();
            }, DEMON_TOAST_LEAVE_MS);
        }, DEMON_TOAST_MIN_MS);
    }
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

// ===== Render trạng thái Predict, Top 5 Leaderboard & Phát thưởng =====
function renderState(state) {
    latestState = state;
    if (state && state.serverTime) {
        serverOffsetMs = state.serverTime - Date.now();
    }

    renderTop5Leaderboard();
    renderGiveaway();
    renderPredictionCard();
}

function renderTop5Leaderboard() {
    if (onlyMode === 'predict') return;
    const panel = document.getElementById('top5-leaderboard');
    const listEl = document.getElementById('top5-list');
    if (!panel || !listEl) return;

    const enabled = latestState?.settings?.show_leaderboard !== false;
    const rows = Array.isArray(latestState?.top5) ? latestState.top5.slice(0, 5) : [];

    if (!enabled || rows.length === 0) {
        panel.classList.remove('visible');
        setTimeout(() => {
            const stillHidden = latestState?.settings?.show_leaderboard === false
                || !Array.isArray(latestState?.top5)
                || latestState.top5.length === 0;
            if (stillHidden) panel.classList.remove('mounted');
        }, 360);
        return;
    }

    listEl.innerHTML = '';
    const medals = ['🥇', '🥈', '🥉'];
    rows.forEach((row, idx) => {
        const div = document.createElement('div');
        div.className = `top5-row${idx === 0 ? ' rank-1' : ''}`;

        const rank = document.createElement('span');
        rank.className = 'top5-rank';
        rank.textContent = medals[idx] || String(idx + 1);

        const name = document.createElement('span');
        name.className = 'top5-name';
        name.textContent = row.name || 'Viewer';

        const val = document.createElement('span');
        val.className = 'top5-val';
        val.textContent = Number(row.demon || 0).toLocaleString('vi-VN');

        div.append(rank, name, val);
        listEl.appendChild(div);
    });

    if (!panel.classList.contains('mounted')) {
        panel.classList.add('mounted');
        requestAnimationFrame(() => panel.classList.add('visible'));
    } else {
        panel.classList.add('visible');
    }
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
