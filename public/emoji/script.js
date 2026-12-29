const socket = io();
const stage = document.getElementById('emoji-stage');

const MAX_ACTIVE_NODES = 36;
const GRAVITY = 2100; // px/s^2
const FLOOR_MARGIN = 10;

const fallingItems = [];
let rafId = null;
let lastFrameTime = 0;

function trimOverflowNodes() {
    while (stage.children.length >= MAX_ACTIVE_NODES) {
        const oldest = stage.firstElementChild;
        if (!oldest) break;
        const idx = fallingItems.findIndex((f) => f.el === oldest);
        if (idx !== -1) fallingItems.splice(idx, 1);
        oldest.remove();
    }
}

function buildMediaContent(payload, size) {
    if (payload.mediaType === 'emoji') {
        const span = document.createElement('span');
        span.className = 'emoji-glyph';
        span.style.fontSize = `${Math.round(size * 0.82)}px`;
        span.textContent = payload.src;
        return span;
    }
    const img = document.createElement('img');
    img.src = payload.src;
    img.alt = payload.keyword || 'emoji';
    return img;
}

// ===== Hiệu ứng 1: FALLING (Rơi từ trên trời, chạm đất nảy nảy rồi biến mất) =====
function spawnFalling(payload) {
    trimOverflowNodes();

    const size = Math.max(32, Math.min(420, Number(payload.size) || 110));
    const el = document.createElement('div');
    el.className = 'emoji-node';
    el.style.width = `${size}px`;
    el.style.height = `${size}px`;
    el.appendChild(buildMediaContent(payload, size));
    stage.appendChild(el);

    const vw = Math.max(size + 40, window.innerWidth);
    const minX = 24;
    const maxX = Math.max(minX, vw - size - 24);
    const x = minX + Math.random() * (maxX - minX);
    const y = -size - Math.random() * 50;

    const item = {
        el,
        size,
        x,
        y,
        vx: (Math.random() - 0.5) * 200,
        vy: 60 + Math.random() * 120,
        rot: (Math.random() - 0.5) * 30,
        vRot: (Math.random() - 0.5) * 260,
        scaleX: 1,
        scaleY: 1,
        restitution: 0.54 + Math.random() * 0.08,
        bounces: 0,
        settledAt: null,
        restDurationMs: 2200 + Math.random() * 700,
        fadeDurationMs: 600,
        opacity: 1
    };

    fallingItems.push(item);
    ensureAnimationLoop();
}

function ensureAnimationLoop() {
    if (rafId !== null) return;
    lastFrameTime = performance.now();
    rafId = requestAnimationFrame(stepFalling);
}

function stepFalling(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
    lastFrameTime = now;

    const vw = window.innerWidth;
    const vh = window.innerHeight;

    for (let i = fallingItems.length - 1; i >= 0; i--) {
        const f = fallingItems[i];
        const floorY = Math.max(0, vh - f.size - FLOOR_MARGIN);

        // Hồi phục độ dẹt squash-and-stretch về 1
        f.scaleX += (1 - f.scaleX) * Math.min(1, dt * 14);
        f.scaleY += (1 - f.scaleY) * Math.min(1, dt * 14);

        if (f.settledAt === null) {
            f.vy += GRAVITY * dt;
            f.x += f.vx * dt;
            f.y += f.vy * dt;
            f.rot += f.vRot * dt;

            // Nảy nhẹ khi chạm mép trái/phải
            if (f.x < 8) {
                f.x = 8;
                f.vx = Math.abs(f.vx) * 0.7;
            } else if (f.x > vw - f.size - 8) {
                f.x = Math.max(8, vw - f.size - 8);
                f.vx = -Math.abs(f.vx) * 0.7;
            }

            // Chạm đất -> nảy lên kèm hiệu ứng đàn hồi
            if (f.y >= floorY) {
                f.y = floorY;
                f.bounces += 1;

                if (Math.abs(f.vy) > 95 && f.bounces <= 7) {
                    f.vy = -Math.abs(f.vy) * f.restitution;
                    f.vx *= 0.8;
                    f.vRot *= 0.7;
                    const impact = Math.min(0.28, Math.abs(f.vy) / 1800 + 0.08);
                    f.scaleX = 1 + impact;
                    f.scaleY = 1 - impact * 0.85;
                } else {
                    f.vy = 0;
                    f.vx *= 0.85;
                    f.vRot = 0;
                    f.settledAt = now;
                }
            }
        } else {
            // Đã dừng dưới đất -> trượt chậm rồi mờ dần biến mất
            f.vx *= Math.pow(0.08, dt);
            f.x += f.vx * dt;
            const age = now - f.settledAt;
            if (age > f.restDurationMs) {
                const fadeProgress = (age - f.restDurationMs) / f.fadeDurationMs;
                if (fadeProgress >= 1) {
                    f.el.remove();
                    fallingItems.splice(i, 1);
                    continue;
                }
                f.opacity = 1 - fadeProgress;
                f.scaleX = 1 - fadeProgress * 0.18;
                f.scaleY = 1 - fadeProgress * 0.18;
            }
        }

        f.el.style.opacity = String(f.opacity);
        f.el.style.transform = `translate3d(${f.x.toFixed(1)}px, ${f.y.toFixed(1)}px, 0) rotate(${f.rot.toFixed(1)}deg) scale(${f.scaleX.toFixed(3)}, ${f.scaleY.toFixed(3)})`;
    }

    if (fallingItems.length > 0) {
        rafId = requestAnimationFrame(stepFalling);
    } else {
        rafId = null;
    }
}

// ===== Hiệu ứng 2: BUZZING (Xuất hiện ngẫu nhiên, rung lắc mạnh rồi biến mất) =====
function spawnBuzzing(payload) {
    trimOverflowNodes();

    const size = Math.max(32, Math.min(420, Number(payload.size) || 110));
    const wrap = document.createElement('div');
    wrap.className = 'emoji-buzz-wrap';
    wrap.style.width = `${size}px`;
    wrap.style.height = `${size}px`;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const padX = Math.max(30, vw * 0.08);
    const padY = Math.max(30, vh * 0.1);
    const maxX = Math.max(padX, vw - size - padX);
    const maxY = Math.max(padY, vh - size - padY);
    const x = padX + Math.random() * (maxX - padX);
    const y = padY + Math.random() * (maxY - padY);

    wrap.style.left = `${x.toFixed(1)}px`;
    wrap.style.top = `${y.toFixed(1)}px`;

    const inner = document.createElement('div');
    inner.className = 'emoji-buzz-inner';
    inner.appendChild(buildMediaContent(payload, size));
    wrap.appendChild(inner);
    stage.appendChild(wrap);

    requestAnimationFrame(() => wrap.classList.add('active'));

    const holdMs = 2100 + Math.random() * 500;
    setTimeout(() => {
        wrap.classList.remove('active');
        wrap.classList.add('leaving');
        setTimeout(() => wrap.remove(), 300);
    }, holdMs);
}

// ===== Socket.io Listener =====
socket.on('trigger_emoji', (payload) => {
    if (!payload || !payload.src) return;
    const count = Math.max(1, Math.min(12, parseInt(payload.count, 10) || 1));

    for (let i = 0; i < count; i++) {
        const delay = i * 110;
        setTimeout(() => {
            if (payload.effect === 'buzzing') {
                spawnBuzzing(payload);
            } else {
                spawnFalling(payload);
            }
        }, delay);
    }
});
