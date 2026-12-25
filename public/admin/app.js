const socket = io();

let currentStatus = null;
let cachedConfigs = {
    alert: null,
    goal: null,
    like: null,
    countdown: null,
    env: null
};

// ===== Helpers =====
function showToast(message, type = 'success') {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3200);
}

async function apiJson(url, options = {}) {
    const res = await fetch(url, {
        headers: { 'Content-Type': 'application/json' },
        ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
}

function copyText(text, label = 'Đã copy!') {
    if (!text) return;
    navigator.clipboard.writeText(text)
        .then(() => showToast(label))
        .catch(() => showToast('Không thể copy tự động', 'error'));
}

function appendLog(entry) {
    const consoleEl = document.getElementById('log-console');
    if (!consoleEl || !entry) return;
    const line = document.createElement('div');
    line.className = `log-line log-${entry.level || 'info'}`;

    const time = entry.time ? new Date(entry.time).toLocaleTimeString('vi-VN') : '';
    const timeSpan = document.createElement('span');
    timeSpan.className = 'log-time';
    timeSpan.textContent = `[${time}]`;

    const msgSpan = document.createElement('span');
    msgSpan.textContent = entry.message || '';

    line.appendChild(timeSpan);
    line.appendChild(msgSpan);
    consoleEl.appendChild(line);

    while (consoleEl.children.length > 250) {
        consoleEl.removeChild(consoleEl.firstChild);
    }
    consoleEl.scrollTop = consoleEl.scrollHeight;
}

// ===== Navigation Tabs =====
document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        const panel = document.getElementById(`tab-${tab}`);
        if (panel) panel.classList.add('active');
    });
});

// Password visibility toggles
document.querySelectorAll('.btn-eye').forEach((btn) => {
    btn.addEventListener('click', () => {
        const input = document.getElementById(btn.dataset.target);
        if (!input) return;
        input.type = input.type === 'password' ? 'text' : 'password';
    });
});

// ===== Render System Status =====
function renderStatus(status) {
    if (!status) return;
    currentStatus = status;

    const dot = document.getElementById('sidebar-dot');
    const sideText = document.getElementById('sidebar-status-text');
    const badge = document.getElementById('main-badge');
    const toggleBtn = document.getElementById('btn-toggle-system');
    const subtitle = document.getElementById('main-subtitle');

    if (status.transitioning) {
        dot.className = 'status-dot busy';
        sideText.textContent = 'Đang xử lý...';
        badge.className = 'badge busy';
        badge.textContent = 'ĐANG CHUYỂN TRẠNG THÁI...';
        toggleBtn.disabled = true;
    } else if (status.running) {
        dot.className = 'status-dot running';
        sideText.textContent = 'Đang chạy';
        badge.className = 'badge running';
        badge.textContent = 'ĐANG CHẠY (LIVE)';
        toggleBtn.disabled = false;
        toggleBtn.className = 'btn btn-stop btn-lg';
        toggleBtn.textContent = '■ STOP';
        subtitle.textContent = 'Hệ thống đang hoạt động và sẵn sàng nhận webhook donate từ APIBank.';
    } else {
        dot.className = 'status-dot stopped';
        sideText.textContent = 'Đang dừng';
        badge.className = 'badge stopped';
        badge.textContent = 'ĐANG DỪNG (STANDBY)';
        toggleBtn.disabled = false;
        toggleBtn.className = 'btn btn-start btn-lg';
        toggleBtn.textContent = '▶ START';
        subtitle.innerHTML = 'Chỉnh cấu hình ở các tab bên trái, sau đó bấm <strong>START</strong> để bật Ngrok, Webhook, YouTube Like và Countdown.';
    }

    // Ngrok
    const ngrokEl = document.getElementById('stat-ngrok');
    const copyWebhookBtn = document.getElementById('btn-copy-webhook');
    if (status.webhookUrl) {
        ngrokEl.textContent = status.webhookUrl;
        ngrokEl.style.color = '#4ade80';
        copyWebhookBtn.disabled = false;
    } else if (status.ngrokError) {
        ngrokEl.textContent = `Lỗi: ${status.ngrokError}`;
        ngrokEl.style.color = '#f87171';
        copyWebhookBtn.disabled = true;
    } else {
        ngrokEl.textContent = 'Chưa kết nối';
        ngrokEl.style.color = '#8fa0be';
        copyWebhookBtn.disabled = true;
    }

    // Groq
    const groqEl = document.getElementById('stat-groq');
    const groq = status.groqStatus || { state: 'idle', message: 'Chưa kiểm tra' };
    groqEl.textContent = groq.message;
    groqEl.style.color = groq.state === 'ok' ? '#4ade80'
        : groq.state === 'error' ? '#f87171'
        : groq.state === 'warn' ? '#fbbf24'
        : '#8fa0be';

    // Background services
    document.getElementById('stat-services').textContent =
        `Like: ${status.likePollerRunning ? 'Đang chạy' : 'Tắt'} • Countdown: ${status.countdownRunning ? 'Đang chạy' : 'Tắt'}`;

    // Widget links
    if (status.widgets) {
        const list = document.getElementById('widget-links');
        const items = [
            { name: '🔔 Alert', url: status.widgets.alert },
            { name: '🎯 Donation Goal', url: status.widgets.goal },
            { name: '👍 Like Goal', url: status.widgets.like },
            { name: '⏱️ Subathon Countdown', url: status.widgets.countdown },
            { name: '✨ Decor Màn Hình', url: status.widgets.decor }
        ];
        list.innerHTML = '';
        items.forEach((item) => {
            const row = document.createElement('div');
            row.className = 'widget-link-row';
            row.innerHTML = `
                <div class="widget-link-info">
                    <div class="widget-link-name">${item.name}</div>
                    <div class="widget-link-url">${item.url}</div>
                </div>
                <div class="btn-group">
                    <button class="btn btn-sm btn-ghost btn-copy-item">📋 Copy</button>
                    <button class="btn btn-sm btn-secondary btn-open-item">↗️ Mở</button>
                </div>
            `;
            row.querySelector('.btn-copy-item').addEventListener('click', () => copyText(item.url, `Đã copy link ${item.name}`));
            row.querySelector('.btn-open-item').addEventListener('click', () => window.open(item.url, '_blank'));
            list.appendChild(row);
        });
    }
}

// ===== Load All Configs =====
async function loadAlertConfig() {
    const cfg = await apiJson('/api/admin/config/alert');
    cachedConfigs.alert = cfg;
    document.getElementById('alert-enable-ai').checked = Boolean(cfg.enable_ai_parsing);
    document.getElementById('alert-enable-sound').checked = cfg.enable_alert_sound !== false;
    document.getElementById('alert-sound-file').value = cfg.alert_sound_file || 'assets/donate_sound.wav';
    const soundVol = cfg.alert_sound_volume !== undefined && cfg.alert_sound_volume !== null ? Number(cfg.alert_sound_volume) : 1;
    document.getElementById('alert-sound-volume').value = soundVol;
    document.getElementById('alert-sound-vol-val').textContent = `${Math.round(soundVol * 100)}%`;

    document.getElementById('alert-enable-vieneu').checked = cfg.enable_vieneu_tts !== false;
    const ttsVol = cfg.tts_volume !== undefined && cfg.tts_volume !== null ? Number(cfg.tts_volume) : 1;
    document.getElementById('alert-tts-volume').value = ttsVol;
    document.getElementById('alert-tts-vol-val').textContent = `${Math.round(ttsVol * 100)}%`;
    document.getElementById('alert-show-log').checked = cfg.showLog !== false;
    document.getElementById('alert-vieneu-voice').value = cfg.vieneu_voice || 'Ngọc Trân';
    document.getElementById('alert-tts-vi').value = cfg.tts_vietnamese || '';
    document.getElementById('alert-tts-en').value = cfg.tts_english || '';

    const density = cfg.rain_density ?? 1;
    document.getElementById('alert-rain-density').value = density;
    document.getElementById('alert-density-val').textContent = density;

    const tiers = cfg.rain_tiers || {};
    document.getElementById('alert-tier1').value = tiers.tier1_min ?? 0;
    document.getElementById('alert-tier2').value = tiers.tier2_min ?? 20000;
    document.getElementById('alert-tier3').value = tiers.tier3_min ?? 50000;
    document.getElementById('alert-tier4').value = tiers.tier4_min ?? 100000;
}

let currentGoalMode = 'donation';

function formatDurationLabel(totalMinutes) {
    const safeSec = Math.max(0, Math.round((Number(totalMinutes) || 0) * 60));
    const h = Math.floor(safeSec / 3600);
    const m = Math.floor((safeSec % 3600) / 60);
    const s = safeSec % 60;
    const mStr = m.toString().padStart(2, '0');
    return s > 0 ? `${h}h ${mStr}p ${s.toString().padStart(2, '0')}s` : `${h}h ${mStr}p`;
}

function setGoalModeUI(mode) {
    currentGoalMode = mode === 'subathon' ? 'subathon' : 'donation';
    document.querySelectorAll('#goal-mode-switcher .mode-pill').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mode === currentGoalMode);
    });
    const donPanel = document.getElementById('goal-panel-donation');
    const subPanel = document.getElementById('goal-panel-subathon');
    if (donPanel) donPanel.style.display = currentGoalMode === 'donation' ? 'block' : 'none';
    if (subPanel) subPanel.style.display = currentGoalMode === 'subathon' ? 'block' : 'none';
}

document.querySelectorAll('#goal-mode-switcher .mode-pill').forEach((btn) => {
    btn.addEventListener('click', () => setGoalModeUI(btn.dataset.mode));
});

function formatShortMinPreview(mins) {
    const totalSec = Math.round((Number(mins) || 0) * 60);
    if (totalSec <= 0) return '0s';
    if (totalSec < 60) return `${totalSec}s`;
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return s > 0 ? `${m}p ${s}s` : `${m}p`;
}

function buildMilestonePreviewText(reducePercent) {
    const factor = Math.max(0.01, (100 - Math.min(99, Math.max(0, Number(reducePercent) || 0))) / 100);
    const baseLike = Number(document.getElementById('sub-like-minutes')?.value) || 0;
    const baseSub = Number(document.getElementById('sub-sub-minutes')?.value) || 0;
    const baseDonMin = Number(document.getElementById('sub-donate-minutes')?.value) || 1;
    const baseDonVnd = Number(document.getElementById('sub-donate-per-vnd')?.value) || 5000;

    const effLike = formatShortMinPreview(baseLike * factor);
    const effSub = formatShortMinPreview(baseSub * factor);
    const effVnd = Math.round(baseDonVnd / factor).toLocaleString('vi-VN');
    return `Like: +${effLike} • Sub: +${effSub} • ${baseDonMin}p = ${effVnd}đ`;
}

function refreshAllMilestonePreviews() {
    document.querySelectorAll('.tier-row').forEach((r) => {
        const pct = r.querySelector('.tier-reduce-percent')?.value;
        const prev = r.querySelector('.tier-preview');
        if (prev) prev.textContent = buildMilestonePreviewText(pct);
    });
}

['sub-like-minutes', 'sub-sub-minutes', 'sub-donate-minutes', 'sub-donate-per-vnd'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', refreshAllMilestonePreviews);
});

function renderRateMilestones(milestones) {
    const container = document.getElementById('donate-tiers-list');
    if (!container) return;
    container.innerHTML = '';
    const list = Array.isArray(milestones) && milestones.length > 0
        ? milestones
        : [{ from_hours: 0, reduce_percent: 0 }];

    list.forEach((m, idx) => {
        const row = document.createElement('div');
        row.className = 'tier-row';
        row.innerHTML = `
            <div class="field">
                <label>Từ mốc giờ (Mốc ${idx + 1})</label>
                <input type="number" class="tier-from-hours" value="${m.from_hours ?? 0}" min="0" step="0.5">
            </div>
            <div class="field">
                <label>Giảm giá trị (%)</label>
                <input type="number" class="tier-reduce-percent" value="${m.reduce_percent ?? 0}" min="0" max="99" step="5">
            </div>
            <div class="field">
                <label>Tỷ lệ thực tế sau giảm</label>
                <div class="tier-preview muted" style="padding: 9px 10px; background: rgba(255,255,255,0.03); border-radius: 7px; font-size: 12.5px;"></div>
            </div>
            <button type="button" class="btn btn-sm btn-ghost btn-del-tier">🗑️</button>
        `;
        const pctInput = row.querySelector('.tier-reduce-percent');
        const prevEl = row.querySelector('.tier-preview');
        prevEl.textContent = buildMilestonePreviewText(m.reduce_percent ?? 0);
        pctInput.addEventListener('input', () => {
            prevEl.textContent = buildMilestonePreviewText(pctInput.value);
        });
        row.querySelector('.btn-del-tier').addEventListener('click', () => {
            if (container.children.length <= 1) {
                showToast('Cần giữ lại ít nhất 1 mốc!', 'error');
                return;
            }
            row.remove();
        });
        container.appendChild(row);
    });
}

function updateSubathonStatsUI(sub) {
    if (!sub) return;
    const totalMinutes = sub.total_target_minutes !== undefined
        ? Number(sub.total_target_minutes)
        : (Number(sub.base_hours) || 0) * 60
            + (Number(sub.bonus_like_minutes) || 0)
            + (Number(sub.bonus_sub_minutes) || 0)
            + (Number(sub.bonus_donate_minutes) || 0);

    document.getElementById('sub-stat-total').textContent = formatDurationLabel(totalMinutes);
    document.getElementById('sub-stat-like').textContent = `+${sub.bonus_like_minutes || 0} phút`;
    document.getElementById('sub-stat-sub').textContent = `+${sub.bonus_sub_minutes || 0} phút`;
    document.getElementById('sub-stat-donate').textContent = `+${sub.bonus_donate_minutes || 0} phút`;

    const tierEl = document.getElementById('sub-stat-tier');
    if (tierEl && sub.active_milestone) {
        const ms = sub.active_milestone;
        tierEl.textContent = ms.reduce_percent > 0
            ? `Mốc ≥${ms.from_hours}h: giảm ${ms.reduce_percent}% (còn ${100 - ms.reduce_percent}%)`
            : `Mốc ≥${ms.from_hours}h: 100% giá trị gốc`;
    }
}

async function loadGoalConfig() {
    const cfg = await apiJson('/api/admin/config/goal');
    cachedConfigs.goal = cfg;
    setGoalModeUI(cfg.mode || 'donation');

    document.getElementById('goal-title').value = cfg.title || '';
    document.getElementById('goal-enemy-size').value = cfg.enemySize ?? 1;
    document.getElementById('goal-current').value = cfg.current ?? 0;
    document.getElementById('goal-target').value = cfg.target ?? 1000000;

    const op = cfg.opacity !== undefined && cfg.opacity !== null ? Number(cfg.opacity) : 1;
    document.getElementById('goal-opacity').value = op;
    document.getElementById('goal-opacity-val').textContent = `${Math.round(op * 100)}%`;

    const sub = cfg.subathon || {};
    document.getElementById('sub-title').value = sub.title || '🧧 STREAM ĐẦU NĂM';
    document.getElementById('sub-base-hours').value = sub.base_hours ?? 8;
    document.getElementById('sub-max-hours').value = sub.max_hours ?? 0;
    document.getElementById('sub-guide-interval').value = sub.guide_interval_seconds ?? 45;
    document.getElementById('sub-guide-duration').value = sub.guide_duration_seconds ?? 10;
    document.getElementById('sub-like-minutes').value = sub.like_minutes ?? 1;
    document.getElementById('sub-sub-minutes').value = sub.sub_minutes ?? 5;
    document.getElementById('sub-donate-minutes').value = sub.donate_minutes ?? 1;
    document.getElementById('sub-donate-per-vnd').value = sub.donate_per_vnd ?? 5000;
    document.getElementById('sub-yt-channel').value = sub.youtube_channel || '';
    document.getElementById('sub-initial-subs').value = sub.initial_subs ?? 0;
    document.getElementById('sub-current-subs').value = sub.current_subs ?? 0;
    document.getElementById('sub-poll-interval').value = sub.sub_poll_interval_seconds ?? 30;
    renderRateMilestones(sub.rate_milestones);
    updateSubathonStatsUI(sub);
}

async function loadLikeConfig() {
    const cfg = await apiJson('/api/admin/config/like');
    cachedConfigs.like = cfg;
    document.getElementById('like-title').value = cfg.title || 'SỐ LIKE';
    document.getElementById('like-video-id').value = cfg.youtube_video_id || '';
    document.getElementById('like-current').value = cfg.current ?? 0;
    document.getElementById('like-target').value = cfg.target ?? 100;
    document.getElementById('like-interval').value = cfg.poll_interval_seconds ?? 15;

    const op = cfg.opacity !== undefined && cfg.opacity !== null ? Number(cfg.opacity) : 1;
    document.getElementById('like-opacity').value = op;
    document.getElementById('like-opacity-val').textContent = `${Math.round(op * 100)}%`;
}

async function loadCountdownConfig() {
    const cfg = await apiJson('/api/admin/config/countdown');
    cachedConfigs.countdown = cfg;
    document.getElementById('cd-title').value = cfg.title || '';
    document.getElementById('cd-start').value = cfg.start || '00:00:00';
    document.getElementById('cd-end').value = cfg.end || '04:00:00';
    document.getElementById('cd-limit').value = cfg.limit || '';
    document.getElementById('cd-increment').value = cfg.incrementPerHundred ?? 0;
    document.getElementById('cd-enemy-size').value = cfg.enemySize ?? 2;
}

let currentDecorTheme = 'christmas';

function setDecorThemeUI(theme) {
    currentDecorTheme = ['none', 'christmas', 'tet'].includes(theme) ? theme : 'christmas';
    document.querySelectorAll('#decor-theme-grid .decor-theme-card').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.theme === currentDecorTheme);
    });
}

document.querySelectorAll('#decor-theme-grid .decor-theme-card').forEach((btn) => {
    btn.addEventListener('click', () => {
        setDecorThemeUI(btn.dataset.theme);
        if (btn.dataset.theme === 'none') {
            document.getElementById('decor-enabled').checked = false;
        } else {
            document.getElementById('decor-enabled').checked = true;
        }
    });
});

async function loadDecorConfig() {
    const cfg = await apiJson('/api/admin/config/decor');
    cachedConfigs.decor = cfg;
    document.getElementById('decor-enabled').checked = Boolean(cfg.enabled);
    document.getElementById('decor-particles').checked = cfg.enable_particles !== false;
    setDecorThemeUI(cfg.theme || 'christmas');

    const op = cfg.opacity !== undefined && cfg.opacity !== null ? Number(cfg.opacity) : 0.9;
    document.getElementById('decor-opacity').value = op;
    document.getElementById('decor-opacity-val').textContent = `${Math.round(op * 100)}%`;

    const sc = Number(cfg.scale) || 1;
    document.getElementById('decor-scale').value = sc;
    document.getElementById('decor-scale-val').textContent = `${Math.round(sc * 100)}%`;
}

document.getElementById('decor-opacity').addEventListener('input', (e) => {
    document.getElementById('decor-opacity-val').textContent = `${Math.round(Number(e.target.value) * 100)}%`;
});
document.getElementById('decor-scale').addEventListener('input', (e) => {
    document.getElementById('decor-scale-val').textContent = `${Math.round(Number(e.target.value) * 100)}%`;
});

document.getElementById('btn-open-decor').addEventListener('click', () => {
    const url = currentStatus?.widgets?.decor || '/decor/index.html';
    window.open(url, '_blank');
});

document.getElementById('btn-save-decor').addEventListener('click', async () => {
    try {
        const isNone = currentDecorTheme === 'none';
        const payload = {
            enabled: !isNone && document.getElementById('decor-enabled').checked,
            theme: currentDecorTheme,
            opacity: Number(document.getElementById('decor-opacity').value),
            scale: Number(document.getElementById('decor-scale').value) || 1,
            enable_particles: document.getElementById('decor-particles').checked
        };
        const res = await apiJson('/api/admin/config/decor', { method: 'PUT', body: JSON.stringify(payload) });
        cachedConfigs.decor = res.data || payload;
        const label = payload.theme === 'tet' ? 'Tết Nguyên Đán' : 'Giáng Sinh';
        showToast(payload.enabled ? `Đã bật Decor (${label}) lên OBS!` : 'Đã chuyển sang Không decor trên OBS!');
    } catch (err) {
        showToast(`Lỗi lưu Decor: ${err.message}`, 'error');
    }
});

async function loadEnvConfig() {
    const cfg = await apiJson('/api/admin/config/env');
    cachedConfigs.env = cfg;
    Object.keys(cfg).forEach((key) => {
        const el = document.getElementById(`env-${key}`);
        if (el) el.value = cfg[key] || '';
    });
    const providerEl = document.getElementById('env-AI_PROVIDER');
    if (providerEl && !cfg.AI_PROVIDER) {
        providerEl.value = cfg.GEMINI_API_KEY ? 'gemini' : 'groq';
    }
}

// ===== Range Sliders live labels =====
document.getElementById('alert-sound-volume').addEventListener('input', (e) => {
    document.getElementById('alert-sound-vol-val').textContent = `${Math.round(Number(e.target.value) * 100)}%`;
});
document.getElementById('alert-tts-volume').addEventListener('input', (e) => {
    document.getElementById('alert-tts-vol-val').textContent = `${Math.round(Number(e.target.value) * 100)}%`;
});
document.getElementById('alert-rain-density').addEventListener('input', (e) => {
    document.getElementById('alert-density-val').textContent = e.target.value;
});
document.getElementById('goal-opacity').addEventListener('input', (e) => {
    document.getElementById('goal-opacity-val').textContent = `${Math.round(Number(e.target.value) * 100)}%`;
});
document.getElementById('like-opacity').addEventListener('input', (e) => {
    document.getElementById('like-opacity-val').textContent = `${Math.round(Number(e.target.value) * 100)}%`;
});

// ===== Main Actions =====
document.getElementById('btn-toggle-system').addEventListener('click', async () => {
    try {
        const endpoint = currentStatus?.running ? '/api/admin/stop' : '/api/admin/start';
        const res = await apiJson(endpoint, { method: 'POST' });
        if (res.status) renderStatus(res.status);
        showToast(res.status?.running ? 'Hệ thống đã START!' : 'Hệ thống đã STOP!');
    } catch (err) {
        showToast(`Lỗi: ${err.message}`, 'error');
    }
});

document.getElementById('btn-copy-webhook').addEventListener('click', () => {
    if (currentStatus?.webhookUrl) {
        copyText(currentStatus.webhookUrl, 'Đã copy Link Webhook APIBank!');
    }
});

document.getElementById('btn-clear-logs').addEventListener('click', async () => {
    await apiJson('/api/admin/logs/clear', { method: 'POST' });
    document.getElementById('log-console').innerHTML = '';
});

// Quick Tests
document.getElementById('btn-test-alert').addEventListener('click', async () => {
    const btn = document.getElementById('btn-test-alert');
    btn.disabled = true;
    btn.textContent = '⏳ Đang tạo âm thanh...';
    try {
        await apiJson('/api/admin/test/alert', {
            method: 'POST',
            body: JSON.stringify({
                name: document.getElementById('test-alert-name').value,
                amount: Number(document.getElementById('test-alert-amount').value) || 50000,
                message: document.getElementById('test-alert-msg').value
            })
        });
        showToast('Đã gửi Test Alert (Full sound + TTS) xuống OBS!');
    } catch (err) {
        showToast(err.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '🔔 Test Alert';
    }
});

document.getElementById('btn-quick-goal').addEventListener('click', async () => {
    try {
        const res = await apiJson('/api/admin/test/goal', { method: 'POST', body: JSON.stringify({ amount: 50000 }) });
        if (res.data) document.getElementById('goal-current').value = res.data.current;
        showToast('Đã cộng +50.000đ vào Goal!');
    } catch (err) {
        showToast(err.message, 'error');
    }
});

document.getElementById('btn-quick-like').addEventListener('click', async () => {
    try {
        const res = await apiJson('/api/admin/test/like', { method: 'POST', body: JSON.stringify({ delta: 1 }) });
        if (res.data) document.getElementById('like-current').value = res.data.current;
        showToast('Đã cộng +1 Like!');
    } catch (err) {
        showToast(err.message, 'error');
    }
});

// ===== Save Handlers =====
document.getElementById('btn-save-alert').addEventListener('click', async () => {
    try {
        const payload = {
            ...(cachedConfigs.alert || {}),
            showLog: document.getElementById('alert-show-log').checked,
            enable_ai_parsing: document.getElementById('alert-enable-ai').checked,
            enable_alert_sound: document.getElementById('alert-enable-sound').checked,
            alert_sound_file: document.getElementById('alert-sound-file').value.trim() || 'assets/donate_sound.wav',
            alert_sound_volume: Number(document.getElementById('alert-sound-volume').value),
            enable_vieneu_tts: document.getElementById('alert-enable-vieneu').checked,
            tts_volume: Number(document.getElementById('alert-tts-volume').value),
            vieneu_voice: document.getElementById('alert-vieneu-voice').value.trim() || 'Ngọc Trân',
            tts_vietnamese: document.getElementById('alert-tts-vi').value,
            tts_english: document.getElementById('alert-tts-en').value,
            rain_density: Number(document.getElementById('alert-rain-density').value),
            rain_tiers: {
                tier1_min: Number(document.getElementById('alert-tier1').value) || 0,
                tier2_min: Number(document.getElementById('alert-tier2').value) || 0,
                tier3_min: Number(document.getElementById('alert-tier3').value) || 0,
                tier4_min: Number(document.getElementById('alert-tier4').value) || 0
            }
        };
        await apiJson('/api/admin/config/alert', { method: 'PUT', body: JSON.stringify(payload) });
        cachedConfigs.alert = payload;
        showToast('Đã lưu cấu hình Alert!');
    } catch (err) {
        showToast(`Lỗi lưu Alert: ${err.message}`, 'error');
    }
});

document.getElementById('btn-add-donate-tier').addEventListener('click', () => {
    const rows = Array.from(document.querySelectorAll('.tier-row')).map((r) => ({
        from_hours: Number(r.querySelector('.tier-from-hours').value) || 0,
        reduce_percent: Number(r.querySelector('.tier-reduce-percent').value) || 0
    }));
    const last = rows[rows.length - 1] || { from_hours: 0, reduce_percent: 0 };
    rows.push({
        from_hours: last.from_hours === 0 ? 12 : last.from_hours + 4,
        reduce_percent: Math.min(90, last.reduce_percent + 20)
    });
    renderRateMilestones(rows);
});

document.getElementById('btn-save-goal').addEventListener('click', async () => {
    try {
        const milestones = Array.from(document.querySelectorAll('.tier-row')).map((r) => ({
            from_hours: Math.max(0, Number(r.querySelector('.tier-from-hours').value) || 0),
            reduce_percent: Math.min(99, Math.max(0, Number(r.querySelector('.tier-reduce-percent').value) || 0))
        }));

        const prevSub = (cachedConfigs.goal && cachedConfigs.goal.subathon) || {};
        const payload = {
            mode: currentGoalMode,
            title: document.getElementById('goal-title').value.trim(),
            target: Number(document.getElementById('goal-target').value) || 1,
            current: Number(document.getElementById('goal-current').value) || 0,
            enemySize: Number(document.getElementById('goal-enemy-size').value) || 1,
            opacity: Number(document.getElementById('goal-opacity').value),
            subathon: {
                ...prevSub,
                title: document.getElementById('sub-title').value.trim() || '🧧 STREAM ĐẦU NĂM',
                base_hours: Math.max(0, Number(document.getElementById('sub-base-hours').value) || 0),
                max_hours: Math.max(0, Number(document.getElementById('sub-max-hours').value) || 0),
                guide_interval_seconds: Math.max(0, parseInt(document.getElementById('sub-guide-interval').value, 10) || 0),
                guide_duration_seconds: Math.max(3, parseInt(document.getElementById('sub-guide-duration').value, 10) || 10),
                like_minutes: Math.max(0, Number(document.getElementById('sub-like-minutes').value) || 0),
                sub_minutes: Math.max(0, Number(document.getElementById('sub-sub-minutes').value) || 0),
                donate_minutes: Math.max(0, Number(document.getElementById('sub-donate-minutes').value) || 0),
                donate_per_vnd: Math.max(1000, Number(document.getElementById('sub-donate-per-vnd').value) || 5000),
                youtube_channel: document.getElementById('sub-yt-channel').value.trim(),
                initial_subs: Math.max(0, parseInt(document.getElementById('sub-initial-subs').value, 10) || 0),
                current_subs: Math.max(0, parseInt(document.getElementById('sub-current-subs').value, 10) || 0),
                sub_poll_interval_seconds: Math.max(15, parseInt(document.getElementById('sub-poll-interval').value, 10) || 30),
                rate_milestones: milestones
            }
        };
        const res = await apiJson('/api/admin/config/goal', { method: 'PUT', body: JSON.stringify(payload) });
        cachedConfigs.goal = res.data || payload;
        if (cachedConfigs.goal.subathon) {
            renderRateMilestones(cachedConfigs.goal.subathon.rate_milestones);
            updateSubathonStatsUI(cachedConfigs.goal.subathon);
        }
        showToast('Đã lưu & cập nhật Goal lên OBS!');
    } catch (err) {
        showToast(`Lỗi lưu Goal: ${err.message}`, 'error');
    }
});

document.getElementById('btn-sync-subs').addEventListener('click', async () => {
    try {
        const channel = document.getElementById('sub-yt-channel').value.trim();
        const res = await apiJson('/api/admin/subathon/sync-subs', {
            method: 'POST',
            body: JSON.stringify({ youtube_channel: channel })
        });
        document.getElementById('sub-initial-subs').value = res.subCount;
        document.getElementById('sub-current-subs').value = res.subCount;
        if (res.data) {
            cachedConfigs.goal = res.data;
            updateSubathonStatsUI(res.data.subathon);
        }
        showToast(`Đã chốt mốc Sub gốc: ${res.subCount.toLocaleString('vi-VN')} sub!`);
    } catch (err) {
        showToast(err.message, 'error');
    }
});

document.getElementById('btn-sub-test-like').addEventListener('click', async () => {
    try {
        await apiJson('/api/admin/test/like', { method: 'POST', body: JSON.stringify({ delta: 1 }) });
        showToast('Đã test +1 Like!');
    } catch (err) {
        showToast(err.message, 'error');
    }
});

document.getElementById('btn-sub-test-sub').addEventListener('click', async () => {
    try {
        const res = await apiJson('/api/admin/test/sub', { method: 'POST', body: JSON.stringify({ delta: 1 }) });
        if (res.data?.subathon) {
            cachedConfigs.goal = res.data;
            document.getElementById('sub-current-subs').value = res.data.subathon.current_subs;
            updateSubathonStatsUI(res.data.subathon);
        }
        showToast('Đã test +1 Sub YouTube!');
    } catch (err) {
        showToast(err.message, 'error');
    }
});

document.getElementById('btn-sub-test-donate').addEventListener('click', async () => {
    try {
        const res = await apiJson('/api/admin/test/goal', { method: 'POST', body: JSON.stringify({ amount: 50000 }) });
        if (res.data?.subathon) {
            cachedConfigs.goal = res.data;
            updateSubathonStatsUI(res.data.subathon);
        }
        showToast('Đã test +50.000đ Donate vào giờ stream!');
    } catch (err) {
        showToast(err.message, 'error');
    }
});

function renderTopChatterStatus(top1) {
    const el = document.getElementById('sub-top1-status');
    if (!el) return;
    if (!top1 || !top1.name) {
        el.textContent = 'Đang chờ người mang huy hiệu 👑 #1 YouTube nhắn lên chat...';
        return;
    }
    el.innerHTML = `Đang dẫn đầu: <strong style="color:#fef08a;">${top1.name}</strong> (👑 #1 YouTube)`;
}

document.getElementById('btn-top1-test').addEventListener('click', async () => {
    try {
        const res = await apiJson('/api/admin/top-chatter/test', {
            method: 'POST',
            body: JSON.stringify({ name: 'Viewer #1', avatar: '/admin/bell-192.png' })
        });
        renderTopChatterStatus(res.top1);
        showToast('Đã hiển thị thử Top 1 bên cạnh Behemoth!');
    } catch (err) {
        showToast(err.message, 'error');
    }
});

document.getElementById('btn-top1-reset').addEventListener('click', async () => {
    try {
        await apiJson('/api/admin/top-chatter/reset', { method: 'POST' });
        renderTopChatterStatus(null);
        showToast('Đã reset Top 1 tương tác!');
    } catch (err) {
        showToast(err.message, 'error');
    }
});

document.getElementById('btn-sub-reset').addEventListener('click', async () => {
    try {
        const res = await apiJson('/api/admin/subathon/reset', { method: 'POST' });
        if (res.data?.subathon) {
            cachedConfigs.goal = res.data;
            updateSubathonStatsUI(res.data.subathon);
        }
        showToast('Đã reset toàn bộ phút thưởng về 0!');
    } catch (err) {
        showToast(err.message, 'error');
    }
});

document.getElementById('btn-goal-reset').addEventListener('click', async () => {
    try {
        const res = await apiJson('/api/admin/test/goal', { method: 'POST', body: JSON.stringify({ reset: 0 }) });
        if (res.data) document.getElementById('goal-current').value = res.data.current;
        showToast('Đã reset Goal về 0đ!');
    } catch (err) {
        showToast(err.message, 'error');
    }
});

document.getElementById('btn-save-like').addEventListener('click', async () => {
    try {
        const payload = {
            title: document.getElementById('like-title').value.trim() || 'SỐ LIKE',
            current: Number(document.getElementById('like-current').value) || 0,
            target: Math.max(1, Number(document.getElementById('like-target').value) || 100),
            youtube_video_id: document.getElementById('like-video-id').value.trim(),
            poll_interval_seconds: Math.max(10, Number(document.getElementById('like-interval').value) || 15),
            opacity: Number(document.getElementById('like-opacity').value)
        };
        await apiJson('/api/admin/config/like', { method: 'PUT', body: JSON.stringify(payload) });
        cachedConfigs.like = payload;
        showToast('Đã lưu & cập nhật Like Goal lên OBS!');
    } catch (err) {
        showToast(`Lỗi lưu Like: ${err.message}`, 'error');
    }
});

document.getElementById('btn-like-add1').addEventListener('click', async () => {
    try {
        const res = await apiJson('/api/admin/test/like', { method: 'POST', body: JSON.stringify({ delta: 1 }) });
        if (res.data) document.getElementById('like-current').value = res.data.current;
        showToast('Đã cộng +1 Like!');
    } catch (err) {
        showToast(err.message, 'error');
    }
});

document.getElementById('btn-like-reset').addEventListener('click', async () => {
    try {
        const res = await apiJson('/api/admin/test/like', { method: 'POST', body: JSON.stringify({ reset: 0 }) });
        if (res.data) document.getElementById('like-current').value = res.data.current;
        showToast('Đã reset Like về 0!');
    } catch (err) {
        showToast(err.message, 'error');
    }
});

document.getElementById('btn-save-countdown').addEventListener('click', async () => {
    try {
        const payload = {
            title: document.getElementById('cd-title').value.trim(),
            start: document.getElementById('cd-start').value.trim() || '00:00:00',
            end: document.getElementById('cd-end').value.trim() || '04:00:00',
            limit: document.getElementById('cd-limit').value.trim(),
            incrementPerHundred: Number(document.getElementById('cd-increment').value) || 0,
            enemySize: Number(document.getElementById('cd-enemy-size').value) || 2
        };
        await apiJson('/api/admin/config/countdown', { method: 'PUT', body: JSON.stringify(payload) });
        showToast('Đã lưu & cập nhật Countdown lên OBS!');
    } catch (err) {
        showToast(`Lỗi lưu Countdown: ${err.message}`, 'error');
    }
});

document.getElementById('btn-save-env').addEventListener('click', async () => {
    try {
        const keys = [
            'PORT', 'WEBHOOK_SECRET', 'NGROK_AUTHTOKEN', 'NGROK_DOMAIN',
            'AI_PROVIDER', 'GEMINI_API_KEY', 'GEMINI_MODEL',
            'GROQ_API_KEY', 'GROQ_MODEL',
            'OPENAI_API_KEY', 'OPENAI_MODEL',
            'YOUTUBE_API_KEY'
        ];
        const payload = {};
        keys.forEach((k) => {
            const el = document.getElementById(`env-${k}`);
            if (el) payload[k] = el.value.trim();
        });
        await apiJson('/api/admin/config/env', { method: 'PUT', body: JSON.stringify(payload) });
        showToast('Đã lưu file .env!');
    } catch (err) {
        showToast(`Lỗi lưu .env: ${err.message}`, 'error');
    }
});

document.getElementById('btn-test-ai').addEventListener('click', async () => {
    const btn = document.getElementById('btn-test-ai');
    const resEl = document.getElementById('test-ai-result');
    const text = document.getElementById('test-ai-input').value.trim();
    const receiverName = document.getElementById('test-ai-receiver').value.trim();
    if (!text) {
        showToast('Hãy nhập chuỗi content để test!', 'error');
        return;
    }

    btn.disabled = true;
    btn.textContent = '⏳ Đang gọi AI...';
    resEl.style.color = '#8fa0be';
    resEl.textContent = 'Đang phân tích...';

    try {
        const res = await apiJson('/api/admin/test/ai', {
            method: 'POST',
            body: JSON.stringify({ text, receiverName })
        });
        const r = res.result || {};
        resEl.style.color = '#4ade80';
        const warnLine = Array.isArray(r.fallbackErrors) && r.fallbackErrors.length > 0
            ? `\n⚠️ Lý do fallback: ${r.fallbackErrors.join(' | ')}`
            : '';
        resEl.textContent = `✅ Nguồn: ${r.provider || 'unknown'} (${r.model || '-'}) • ${res.elapsedMs}ms\n👤 Người gửi: ${r.senderName}\n💬 Lời nhắn:  ${r.message}${warnLine}`;
    } catch (err) {
        resEl.style.color = '#f87171';
        resEl.textContent = `❌ Lỗi Test AI: ${err.message}`;
    } finally {
        btn.disabled = false;
        btn.textContent = '🧪 Chạy Test AI';
    }
});

// ===== Socket.io Realtime Updates =====
let serverLostTimer = null;

socket.on('connect', () => {
    if (serverLostTimer) {
        clearTimeout(serverLostTimer);
        serverLostTimer = null;
    }
    socket.emit('join_admin');
});

// Khi CMD / Server bị tắt -> tự động đóng luôn cửa sổ Donation Studio
socket.on('disconnect', () => {
    if (serverLostTimer) clearTimeout(serverLostTimer);
    serverLostTimer = setTimeout(async () => {
        if (socket.connected) return;
        try {
            const r = await fetch('/api/admin/status', { signal: AbortSignal.timeout(1200) });
            if (r.ok) return;
        } catch (_) {
            // Server đã tắt hẳn -> đóng cửa sổ app
            window.open('', '_self');
            window.close();
        }
    }, 1200);
});

// Khi người dùng đóng cửa sổ Donation Studio -> gửi tín hiệu tắt Server & CMD
window.addEventListener('pagehide', () => {
    try {
        navigator.sendBeacon('/api/admin/shutdown');
    } catch (_) {}
});

socket.on('system_status', (status) => {
    renderStatus(status);
});

socket.on('system_log', (entry) => {
    appendLog(entry);
});

// Đồng bộ lại số tiền / số like / subathon hiển thị trên form khi có sự kiện thật
socket.on('update_goal', (data) => {
    if (!data) return;
    cachedConfigs.goal = data;
    if (data.current !== undefined) {
        const el = document.getElementById('goal-current');
        if (el && document.activeElement !== el) el.value = data.current;
    }
    if (data.subathon) {
        updateSubathonStatsUI(data.subathon);
        const curSubEl = document.getElementById('sub-current-subs');
        if (curSubEl && document.activeElement !== curSubEl) curSubEl.value = data.subathon.current_subs ?? 0;
        const initSubEl = document.getElementById('sub-initial-subs');
        if (initSubEl && document.activeElement !== initSubEl) initSubEl.value = data.subathon.initial_subs ?? 0;
    }
});

socket.on('update_like', (data) => {
    if (data && data.current !== undefined) {
        const el = document.getElementById('like-current');
        if (el && document.activeElement !== el) el.value = data.current;
    }
});

socket.on('update_top_chatter', (top1) => {
    renderTopChatterStatus(top1);
});

async function loadVersionInfo() {
    const infoEl = document.getElementById('app-version-info');
    if (!infoEl) return;
    try {
        const v = await apiJson('/api/admin/version');
        if (v.ok) {
            infoEl.innerHTML = `Nhánh <code>${v.branch}</code> • Commit <code>${v.hash}</code> — ${v.subject}`;
        } else {
            infoEl.textContent = 'Không thể đọc thông tin phiên bản Git.';
        }
    } catch (_) {
        infoEl.textContent = 'Không thể đọc thông tin phiên bản Git.';
    }
}

document.getElementById('btn-git-pull').addEventListener('click', async () => {
    const btn = document.getElementById('btn-git-pull');
    const resEl = document.getElementById('git-pull-result');
    btn.disabled = true;
    btn.textContent = '⏳ Đang kéo bản mới...';
    resEl.style.color = '#8fa0be';
    resEl.textContent = 'Đang chạy git pull từ GitHub...';

    try {
        const res = await apiJson('/api/admin/update', { method: 'POST' });
        if (res.updated) {
            resEl.style.color = '#4ade80';
            resEl.textContent = `🎉 Đã cập nhật thành công (${res.beforeHash} → ${res.hash})!\nHãy đóng và mở lại Donation Studio (run.bat) để áp dụng code mới.\n\n${res.output || ''}`.trim();
            showToast(`Đã cập nhật lên bản ${res.hash}! Hãy mở lại app.`);
        } else {
            resEl.style.color = '#4ade80';
            resEl.textContent = `✅ Bạn đang ở phiên bản mới nhất (${res.hash}).`;
            showToast('Đang ở phiên bản mới nhất!');
        }
        await loadVersionInfo();
    } catch (err) {
        resEl.style.color = '#f87171';
        resEl.textContent = `❌ Lỗi cập nhật: ${err.message}`;
        showToast(`Lỗi git pull: ${err.message}`, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '⬇️ Cập nhật phiên bản';
    }
});

// ===== Bootstrap =====
async function init() {
    try {
        const statusData = await apiJson('/api/admin/status');
        renderStatus(statusData);
        if (Array.isArray(statusData.logs)) {
            statusData.logs.forEach(appendLog);
        }
        await Promise.all([
            loadAlertConfig(),
            loadGoalConfig(),
            loadLikeConfig(),
            loadCountdownConfig(),
            loadDecorConfig(),
            loadEnvConfig(),
            loadVersionInfo(),
            apiJson('/api/admin/top-chatter').then((d) => renderTopChatterStatus(d.top1)).catch(() => {})
        ]);
    } catch (err) {
        showToast(`Lỗi khởi tạo giao diện: ${err.message}`, 'error');
    }
}

init();
