const socket = io();

const rootEl = document.getElementById('decor-root');
const particlesEl = document.getElementById('decor-particles');
const xmasEl = document.getElementById('decor-christmas');
const tetEl = document.getElementById('decor-tet');

let lastParticleKey = '';

function rebuildParticles(theme, enabled) {
    const key = enabled ? theme : 'off';
    if (key === lastParticleKey) return;
    lastParticleKey = key;

    particlesEl.innerHTML = '';
    if (!enabled) return;

    // Số lượng ít và nhẹ nhàng để không che tầm nhìn game
    const count = theme === 'christmas' ? 20 : 14;
    for (let i = 0; i < count; i++) {
        const el = document.createElement('div');
        if (theme === 'christmas') {
            if (i % 3 === 0) {
                el.className = 'particle snow-flake';
                el.textContent = i % 6 === 0 ? '❄' : '✦';
                el.style.fontSize = `${(10 + Math.random() * 6).toFixed(0)}px`;
            } else {
                el.className = 'particle snow';
                const size = (4 + Math.random() * 4.5).toFixed(1);
                el.style.width = `${size}px`;
                el.style.height = `${size}px`;
            }
        } else {
            el.className = i % 2 === 0 ? 'particle petal-mai' : 'particle petal-dao';
            const w = (7 + Math.random() * 4).toFixed(1);
            const h = (5 + Math.random() * 3).toFixed(1);
            el.style.width = `${w}px`;
            el.style.height = `${h}px`;
        }

        // Phân bổ ưu tiên vùng viền trái/phải nhiều hơn để vùng giữa thoáng
        const leftPct = (i % 3 === 0)
            ? (Math.random() * 22)
            : (i % 3 === 1 ? (78 + Math.random() * 20) : (22 + Math.random() * 56));
        el.style.left = `${leftPct.toFixed(1)}vw`;
        el.style.animationDuration = `${(9 + Math.random() * 7).toFixed(1)}s`;
        el.style.animationDelay = `${(-Math.random() * 14).toFixed(1)}s`;
        el.style.setProperty('--p-drift', `${((Math.random() - 0.5) * 70).toFixed(0)}px`);
        el.style.setProperty('--p-opacity', (0.4 + Math.random() * 0.35).toFixed(2));

        particlesEl.appendChild(el);
    }
}

function applyDecorConfig(cfg) {
    if (!cfg) return;

    const enabled = Boolean(cfg.enabled);
    const theme = cfg.theme === 'tet' ? 'tet' : (cfg.theme === 'none' ? 'none' : 'christmas');

    const rawOp = cfg.opacity !== undefined && cfg.opacity !== null && String(cfg.opacity).trim() !== ''
        ? Number(cfg.opacity) : 0.9;
    const opacity = Number.isNaN(rawOp) ? 0.9 : Math.min(1, Math.max(0, rawOp));

    const rawScale = Number(cfg.scale);
    const scale = Number.isNaN(rawScale) || rawScale <= 0 ? 1 : Math.min(1.6, Math.max(0.5, rawScale));

    rootEl.style.opacity = opacity;
    rootEl.style.setProperty('--decor-scale', scale);

    if (!enabled || theme === 'none') {
        rootEl.classList.add('decor-hidden');
        rebuildParticles(theme, false);
        return;
    }

    rootEl.classList.remove('decor-hidden');
    xmasEl.classList.toggle('active', theme === 'christmas');
    tetEl.classList.toggle('active', theme === 'tet');
    rebuildParticles(theme, cfg.enable_particles !== false);
}

socket.on('connect', () => {
    socket.emit('request_decor_init');
});

socket.on('update_decor', (cfg) => {
    applyDecorConfig(cfg);
});
