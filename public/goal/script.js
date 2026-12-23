const socket = io();

let guideCycleTimer = null;
let guideHideTimer = null;
let guideInitTimer = null;
let lastGuideSignature = '';

// Format tiền có dấu phẩy
const formatMoney = (amount) => {
    return Math.round(amount).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
};

// Format tổng số phút thành hiển thị dễ đọc (vd: "8h 45p" hoặc "8h 45p 30s")
const formatStreamDuration = (totalMinutes) => {
    const totalSec = Math.max(0, Math.round((Number(totalMinutes) || 0) * 60));
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const mStr = m.toString().padStart(2, '0');
    if (s > 0) {
        return `${h}h ${mStr}p ${s.toString().padStart(2, '0')}s`;
    }
    return `${h}h ${mStr}p`;
};

// Áp dụng độ mờ (opacity) cho widget Goal
const applyGoalOpacity = (rawOpacity) => {
    const hasOpacity = rawOpacity !== undefined && rawOpacity !== null && String(rawOpacity).trim() !== '';
    const parsed = hasOpacity ? Number(rawOpacity) : 1;
    const opacity = Number.isNaN(parsed) ? 1 : Math.min(1, Math.max(0, parsed));

    ['theme-bar', 'theme-pandora'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.style.opacity = opacity;
    });
};

// Hiển thị hiệu ứng chữ bay lên & nháy sáng trên bảng Pandora khi được cộng phút
const showBonusPopup = (label) => {
    const container = document.getElementById('bonus-popup-container');
    if (!container || !label) return;
    const el = document.createElement('div');
    el.className = 'bonus-popup';
    el.innerText = label;
    container.appendChild(el);
    setTimeout(() => el.remove(), 2200);

    const plaque = document.getElementById('pandora-plaque');
    if (plaque) {
        plaque.classList.remove('pandora-pulse');
        void plaque.offsetWidth;
        plaque.classList.add('pandora-pulse');
    }
};

// Dừng toàn bộ lịch hiện panel hướng dẫn bên phải
const stopGuideTimers = () => {
    if (guideCycleTimer) { clearInterval(guideCycleTimer); guideCycleTimer = null; }
    if (guideHideTimer) { clearTimeout(guideHideTimer); guideHideTimer = null; }
    if (guideInitTimer) { clearTimeout(guideInitTimer); guideInitTimer = null; }
    const panel = document.getElementById('pandora-guide-panel');
    if (panel) panel.classList.remove('visible');
};

// Format phút gọn đẹp (vd: 1 -> "+1 phút", 0.8 -> "+48 giây", 1.5 -> "+1p 30s")
const formatBonusMinuteText = (mins) => {
    const totalSec = Math.round((Number(mins) || 0) * 60);
    if (totalSec <= 0) return '+0s';
    if (totalSec < 60) return `+${totalSec} giây`;
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return s > 0 ? `+${m}p ${s}s` : `+${m} phút`;
};

// Cập nhật nội dung và chu kỳ hiện panel hướng dẫn bên phải (tự phản ánh % giảm mốc hiện tại)
const updatePandoraGuide = (sub) => {
    const panel = document.getElementById('pandora-guide-panel');
    const listEl = document.getElementById('pandora-guide-list');
    if (!panel || !listEl) return;

    const activeMs = sub.active_milestone || { from_hours: 0, reduce_percent: 0, factor: 1 };
    const factor = Number(activeMs.factor) || Math.max(0.01, (100 - (Number(activeMs.reduce_percent) || 0)) / 100);
    const eff = sub.effective_rates || {
        like_minutes: (Number(sub.like_minutes) || 0) * factor,
        sub_minutes: (Number(sub.sub_minutes) || 0) * factor,
        donate_minutes: Number(sub.donate_minutes) || 1,
        donate_per_vnd: Math.round((Number(sub.donate_per_vnd) || 5000) / factor)
    };

    const headerEl = panel.querySelector('.guide-header');
    if (headerEl) {
        headerEl.textContent = activeMs.reduce_percent > 0
            ? `✦ CỘNG GIỜ STREAM (-${activeMs.reduce_percent}%) ✦`
            : '✦ CỘNG GIỜ STREAM ✦';
    }

    const rows = [];
    if ((Number(eff.like_minutes) || 0) > 0) {
        rows.push({ label: '👍 Bấm Like', val: formatBonusMinuteText(eff.like_minutes) });
    }
    if ((Number(eff.sub_minutes) || 0) > 0) {
        rows.push({ label: '🔔 Sub kênh', val: formatBonusMinuteText(eff.sub_minutes) });
    }
    if ((Number(eff.donate_minutes) || 0) > 0 && (Number(eff.donate_per_vnd) || 0) > 0) {
        const vnd = Math.round(Number(eff.donate_per_vnd));
        const vndLabel = vnd >= 1000 && vnd % 1000 === 0 ? `${vnd / 1000}k` : `${formatMoney(vnd)}đ`;
        rows.push({ label: `💸 Donate ${vndLabel}`, val: formatBonusMinuteText(eff.donate_minutes) });
    }

    listEl.innerHTML = rows.map((r) => `
        <div class="guide-row">
            <span>${r.label}</span>
            <span class="guide-val">${r.val}</span>
        </div>
    `).join('');

    const intervalSec = Math.max(0, Math.floor(Number(sub.guide_interval_seconds) || 0));
    const durationSec = Math.max(3, Math.floor(Number(sub.guide_duration_seconds) || 10));
    const sig = `${intervalSec}:${durationSec}:${rows.length}`;

    if (sig === lastGuideSignature) return;
    lastGuideSignature = sig;

    stopGuideTimers();
    if (intervalSec <= 0 || rows.length === 0) return;

    const showOnce = () => {
        panel.classList.add('visible');
        if (guideHideTimer) clearTimeout(guideHideTimer);
        guideHideTimer = setTimeout(() => {
            panel.classList.remove('visible');
        }, durationSec * 1000);
    };

    // Hiện lần đầu sau 3s để streamer kiểm tra ngay trên OBS, sau đó lặp mỗi X giây
    guideInitTimer = setTimeout(showOnce, 3000);
    const periodMs = Math.max(durationSec + 2, intervalSec) * 1000;
    guideCycleTimer = setInterval(showOnce, periodMs);
};

// Chế độ 1: Goal Donate thường (Thanh ngang HoMM3 + nhân vật chạy trên đầu)
const renderDonationGoal = (goalData) => {
    stopGuideTimers();
    lastGuideSignature = '';
    const barEl = document.getElementById('theme-bar');
    const pandoraEl = document.getElementById('theme-pandora');
    if (barEl) barEl.style.display = 'block';
    if (pandoraEl) pandoraEl.style.display = 'none';

    const current = goalData.current || 0;
    const target = goalData.target || 1;
    const title = goalData.title || 'Donation Goal';
    const enemySize = goalData.enemySize || 1;
    const clamped = Math.min(100, Math.max(0, (current / target) * 100));

    document.getElementById('bar-title-text').innerText = title;
    document.getElementById('bar-current-text').innerText = formatMoney(current);
    document.getElementById('bar-target-text').innerText = formatMoney(target);
    document.getElementById('progress-fill').style.width = `${clamped}%`;

    const charImg = document.getElementById('bar-character');
    if (charImg) {
        const baseHeight = 60;
        charImg.style.height = `${baseHeight * enemySize}px`;

        let charIndex = Math.floor(clamped / 12.5) + 1;
        if (charIndex > 8) charIndex = 8;
        if (charIndex < 1) charIndex = 1;

        const webpSrc = `assets/enemy${charIndex}.webp`;
        const gifSrc = `assets/enemy${charIndex}.gif`;

        if (!charImg.src.endsWith(webpSrc) && !charImg.src.endsWith(gifSrc)) {
            charImg.src = webpSrc;
            charImg.onerror = () => {
                if (charImg.src.endsWith('.webp')) {
                    charImg.src = gifSrc;
                }
            };
        }

        charImg.style.display = 'block';
        charImg.style.left = `${clamped}%`;
    }

    const barContainer = document.getElementById('goal-bar-container');
    if (barContainer) {
        if (clamped >= 100) {
            barContainer.classList.add('bar-completed');
        } else {
            barContainer.classList.remove('bar-completed');
        }
    }
};

// Chế độ 2: Goal giờ stream (Bảng Pandora's Box vô hạn — không progress, không quái vật)
const renderPandoraStreamGoal = (goalData) => {
    const barEl = document.getElementById('theme-bar');
    const pandoraEl = document.getElementById('theme-pandora');
    if (barEl) barEl.style.display = 'none';
    if (pandoraEl) pandoraEl.style.display = 'flex';

    const sub = goalData.subathon || {};
    const totalMinutes = sub.total_target_minutes !== undefined
        ? Number(sub.total_target_minutes)
        : (Number(sub.base_hours) || 8) * 60
            + (Number(sub.bonus_like_minutes) || 0)
            + (Number(sub.bonus_sub_minutes) || 0)
            + (Number(sub.bonus_donate_minutes) || 0);

    document.getElementById('pandora-description').innerText = sub.title || 'STREAM ĐẦU NĂM';
    document.getElementById('pandora-hours').innerText = formatStreamDuration(totalMinutes);

    const behemothEl = document.getElementById('pandora-behemoth');
    if (behemothEl) {
        const sizeFactor = Number(goalData.enemySize) || 2.5;
        behemothEl.style.height = `${Math.round(48 * sizeFactor)}px`;
    }

    updatePandoraGuide(sub);

    if (goalData.last_bonus_event && goalData.last_bonus_event.label) {
        showBonusPopup(goalData.last_bonus_event.label);
    }
};

// Hàm cập nhật chung
const updateGoalUI = (goalData) => {
    if (!goalData) return;
    applyGoalOpacity(goalData.opacity);

    if (goalData.mode === 'subathon') {
        renderPandoraStreamGoal(goalData);
    } else {
        renderDonationGoal(goalData);
    }
};

// Cập nhật hiển thị Avatar + Tên người Top 1 tương tác bên phải Behemoth
const updateTopChatterUI = (top1) => {
    const wrap = document.getElementById('pandora-top1');
    const avatarEl = document.getElementById('pandora-top1-avatar');
    const nameEl = document.getElementById('pandora-top1-name');
    if (!wrap || !avatarEl || !nameEl) return;

    if (!top1 || !top1.name) {
        wrap.classList.remove('visible');
        return;
    }

    nameEl.innerText = top1.name;
    if (top1.avatar) {
        if (avatarEl.src !== top1.avatar) {
            avatarEl.src = top1.avatar;
        }
        avatarEl.style.display = 'block';
    } else {
        avatarEl.style.display = 'none';
    }
    wrap.classList.add('visible');
};

// Khi vừa mở trang, yêu cầu Server gửi số liệu Goal hiện tại
socket.on('connect', () => {
    console.log("Đã kết nối Server. Yêu cầu tải dữ liệu Goal...");
    socket.emit('request_goal_init');
    socket.emit('request_top_chatter_init');
});

// Lắng nghe sự kiện
socket.on('update_goal', (goalData) => {
    console.log("Cập nhật Goal:", goalData);
    updateGoalUI(goalData);
});

socket.on('update_top_chatter', (top1) => {
    updateTopChatterUI(top1);
});
