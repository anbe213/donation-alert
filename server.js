require('dotenv').config();
const dns = require('dns');
dns.setDefaultResultOrder('ipv4first');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

// Tự động tạo các file config runtime từ file *.example.json khi clone sang máy mới
function ensureRuntimeConfigs() {
    const pairs = [
        ['public/alert/config.json', 'public/alert/config.example.json'],
        ['public/goal/goal.json', 'public/goal/goal.example.json'],
        ['public/like/like.json', 'public/like/like.example.json'],
        ['public/countdown/countdown.json', 'public/countdown/countdown.example.json'],
        ['public/decor/decor.json', 'public/decor/decor.example.json'],
        ['public/predict/predict.json', 'public/predict/predict.example.json'],
        ['public/emoji/emoji.json', 'public/emoji/emoji.example.json']
    ];
    for (const [targetRel, exampleRel] of pairs) {
        const targetPath = path.join(__dirname, targetRel);
        const examplePath = path.join(__dirname, exampleRel);
        if (!fs.existsSync(targetPath) && fs.existsSync(examplePath)) {
            fs.copyFileSync(examplePath, targetPath);
            console.log(`📄 Đã tự động tạo ${targetRel} từ ${exampleRel}`);
        }
    }
}
ensureRuntimeConfigs();

const webhookController = require('./controllers/webhookController');
const systemManager = require('./services/systemManager');
const likeService = require('./services/youtubeLikeService');
const streamGoalService = require('./services/streamGoalService');
const youtubeChatService = require('./services/youtubeChatService');
const predictService = require('./services/predictService');
const { createAdminRouter, requireLocalhost } = require('./routes/adminRoutes');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: '*'
    }
});

const PORT = process.env.PORT || 3000;

// Khởi tạo SystemManager để bắt log realtime và quản lý vòng đời Start/Stop
systemManager.init(io, PORT);

// Middleware lưu lại raw body để verify signature (hỗ trợ upload ảnh/GIF Emoji base64)
app.use(express.json({
    limit: '15mb',
    verify: (req, res, buf) => {
        req.rawBody = buf;
    }
}));

// Gán io vào req để controller có thể gọi
app.use((req, res, next) => {
    req.io = io;
    next();
});

// Chặn truy cập Control Panel từ bên ngoài (qua Ngrok)
app.use(['/', '/index.html', '/admin'], (req, res, next) => {
    if (req.path === '/' || req.path === '/index.html' || req.baseUrl === '/admin') {
        return requireLocalhost(req, res, next);
    }
    next();
});

let shutdownTimer = null;

function cancelScheduledShutdown() {
    if (shutdownTimer) {
        clearTimeout(shutdownTimer);
        shutdownTimer = null;
    }
}

function scheduleShutdown(delayMs = 2500) {
    cancelScheduledShutdown();
    shutdownTimer = setTimeout(async () => {
        console.log('👋 Cửa sổ Donation Studio đã đóng. Tự động tắt server & CMD...');
        try {
            await systemManager.stop();
        } catch (_) {}
        process.exit(0);
    }, delayMs);
}

// API quản trị cho giao diện Control Panel (chỉ cho phép localhost)
app.use('/api/admin', createAdminRouter(io, { scheduleShutdown, cancelScheduledShutdown }));

// Phục vụ file tĩnh cho Frontend & OBS Widgets (tắt cache với html/js/css để OBS luôn nhận bản mới sau git pull)
app.use(express.static(path.join(__dirname, 'public'), {
    setHeaders: (res, filePath) => {
        if (/\.(html|js|css)$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
    }
}));

// Định tuyến API Webhook (chỉ nhận khi hệ thống đang ở trạng thái Start)
app.post('/api/apibank/webhook', (req, res) => {
    if (!systemManager.running) {
        console.log('[Webhook] Hệ thống đang ở trạng thái Dừng (Standby). Trả 503 để APIBank gửi lại sau khi bấm Start.');
        return res.status(503).send('System is stopped');
    }
    return webhookController.handleWebhook(req, res);
});

// API Test nhanh hiệu ứng Like Goal (chỉ localhost)
app.get('/api/like/test', requireLocalhost, (req, res) => {
    try {
        const config = likeService.getLikeConfig();

        if (req.query.reset !== undefined) {
            config.current = parseInt(req.query.reset, 10) || 0;
            likeService.saveLikeConfig(config);
            io.emit('update_like', {
                current: config.current,
                target: config.target,
                delta: 0,
                title: config.title,
                opacity: config.opacity
            });
            return res.send(`Đã reset Like về: ${config.current}`);
        }

        const delta = parseInt(req.query.delta, 10) || 1;
        config.current = (config.current || 0) + delta;
        likeService.saveLikeConfig(config);

        io.emit('update_like', {
            current: config.current,
            target: config.target,
            delta: delta,
            title: config.title,
            opacity: config.opacity
        });
        if (delta > 0) {
            streamGoalService.applyLikeBonus(delta, io);
        }

        res.send(`Đã cộng thêm +${delta} Like! Tổng hiện tại: ${config.current}/${config.target}`);
    } catch (err) {
        res.status(500).send('Lỗi: ' + err.message);
    }
});

// API Test nhanh Goal (chỉ localhost)
app.get('/api/goal/test', requireLocalhost, (req, res) => {
    try {
        const goalPath = path.join(__dirname, 'public/goal/goal.json');
        if (fs.existsSync(goalPath)) {
            const goalData = JSON.parse(fs.readFileSync(goalPath, 'utf8'));
            if (req.query.reset !== undefined) {
                goalData.current = parseInt(req.query.reset, 10) || 0;
            } else if (req.query.set !== undefined) {
                goalData.current = parseInt(req.query.set, 10) || 0;
            } else {
                const add = parseInt(req.query.amount || req.query.delta, 10) || 50000;
                goalData.current = (Number(goalData.current) || 0) + add;
            }
            fs.writeFileSync(goalPath, JSON.stringify(goalData, null, 2), 'utf8');
            io.emit('update_goal', goalData);
            return res.send(`Đã cập nhật Goal current: ${goalData.current.toLocaleString('vi-VN')}đ`);
        }
        res.status(404).send('Không tìm thấy file goal.json');
    } catch (err) {
        res.status(500).send('Lỗi: ' + err.message);
    }
});

// Socket.io kết nối
io.on('connection', (socket) => {
    const remote = socket.handshake.address || '';
    const hasForwarded = Boolean(socket.handshake.headers['x-forwarded-for'] || socket.handshake.headers['x-forwarded-host']);
    const isLocalSocket = !hasForwarded && (remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1');

    socket.on('join_admin', () => {
        if (!isLocalSocket) return;
        cancelScheduledShutdown();
        socket.join('admin');
        socket.emit('system_status', systemManager.getStatus());
    });

    // Gửi trạng thái Goal khi có client yêu cầu
    socket.on('request_goal_init', () => {
        try {
            const goalPayload = streamGoalService.buildGoalPayload(streamGoalService.getGoalConfig());
            socket.emit('update_goal', goalPayload);
            socket.emit('update_top_chatter', youtubeChatService.getTopChatter());
        } catch (e) {
            console.error('[Socket] Lỗi đọc goal.json:', e.message);
        }
    });

    socket.on('request_top_chatter_init', () => {
        socket.emit('update_top_chatter', youtubeChatService.getTopChatter());
    });

    // Gửi trạng thái Countdown khi có client yêu cầu
    socket.on('request_countdown_init', () => {
        try {
            const cdPath = path.join(__dirname, 'public/countdown/countdown.json');
            if (fs.existsSync(cdPath)) {
                const cdData = JSON.parse(fs.readFileSync(cdPath, 'utf8'));
                if (!cdData.real_start_time || cdData.real_start_time.trim() === '') {
                    cdData.real_start_time = new Date().toISOString();
                    fs.writeFileSync(cdPath, JSON.stringify(cdData, null, 2), 'utf8');
                }
                socket.emit('update_countdown', cdData);
            }
        } catch (e) {
            console.error('[Socket] Lỗi đọc countdown.json:', e.message);
        }
    });

    // Gửi trạng thái Like Goal khi có client yêu cầu
    socket.on('request_like_init', () => {
        try {
            const config = likeService.getLikeConfig();
            socket.emit('update_like', {
                current: config.current,
                target: config.target,
                delta: 0,
                title: config.title,
                opacity: config.opacity
            });
        } catch (e) {
            console.error('[Socket] Lỗi đọc like.json:', e.message);
        }
    });
    // Gửi trạng thái Decor màn hình khi có client yêu cầu
    socket.on('request_decor_init', () => {
        try {
            const decorPath = path.join(__dirname, 'public/decor/decor.json');
            if (fs.existsSync(decorPath)) {
                const decorData = JSON.parse(fs.readFileSync(decorPath, 'utf8'));
                socket.emit('update_decor', decorData);
            }
        } catch (e) {
            console.error('[Socket] Lỗi đọc decor.json:', e.message);
        }
    });

    // Gửi trạng thái Predict & Phát thưởng khi OBS widget kết nối
    socket.on('request_predict_init', async () => {
        try {
            await predictService.refreshTop5();
        } catch (_) {}
        socket.emit('update_predict', predictService.getPublicState());
    });
});

// Khởi chạy Server (mặc định ở trạng thái Standby chờ bấm Start trên giao diện Control Panel)
server.listen(PORT, async () => {
    await predictService.restoreActivePrediction();
    console.log(`\n===========================================`);
    console.log(`🖥️  Control Panel: http://localhost:${PORT}/`);
    console.log(`🔗 Alert:         http://localhost:${PORT}/alert/index.html`);
    console.log(`🔗 Goal:          http://localhost:${PORT}/goal/index.html`);
    console.log(`🔗 Countdown:     http://localhost:${PORT}/countdown/index.html`);
    console.log(`🔗 Like Goal:     http://localhost:${PORT}/like/index.html`);
    console.log(`🔗 Decor:         http://localhost:${PORT}/decor/index.html`);
    console.log(`🔗 Predict:       http://localhost:${PORT}/predict/index.html`);
    console.log(`🔗 Leaderboard:   http://localhost:${PORT}/predict/leaderboard.html`);
    console.log(`🔗 Emoji:         http://localhost:${PORT}/emoji/index.html`);
    console.log(`⏸️  Trạng thái: Đang chờ bấm nút START trên giao diện.`);
    console.log(`===========================================\n`);

    if (process.argv.includes('--autostart') || process.env.AUTO_START === 'true') {
        await systemManager.start();
    }
});

// Đóng dịch vụ gọn gàng khi thoát app
process.on('SIGINT', async () => {
    console.log('Đang đóng server...');
    await systemManager.stop();
    process.exit(0);
});
