const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const ngrok = require('@ngrok/ngrok');
const likeService = require('./youtubeLikeService');
const streamGoalService = require('./streamGoalService');
const youtubeChatService = require('./youtubeChatService');
const webhookController = require('../controllers/webhookController');
const aiParserService = require('./aiParserService');

const ROOT_DIR = path.join(__dirname, '..');
const ENV_PATH = path.join(ROOT_DIR, '.env');
const ALERT_CONFIG_PATH = path.join(ROOT_DIR, 'public/alert/config.json');
const COUNTDOWN_PATH = path.join(ROOT_DIR, 'public/countdown/countdown.json');

const MAX_LOGS = 200;

class SystemManager {
    constructor() {
        this.io = null;
        this.port = process.env.PORT || 3000;
        this.running = false;
        this.transitioning = false;
        this.ngrokListener = null;
        this.ngrokUrl = null;
        this.ngrokError = null;
        this.groqStatus = { state: 'idle', message: 'Chưa kiểm tra' };
        this.countdownInterval = null;
        this.startedAt = null;
        this.logs = [];
        this._consoleHooked = false;
    }

    init(io, port) {
        this.io = io;
        this.port = port;
        this.hookConsole();
    }

    hookConsole() {
        if (this._consoleHooked) return;
        this._consoleHooked = true;

        const origLog = console.log.bind(console);
        const origWarn = console.warn.bind(console);
        const origError = console.error.bind(console);

        const pushLog = (level, args) => {
            const text = args.map((a) => {
                if (typeof a === 'string') return a;
                try {
                    return JSON.stringify(a);
                } catch (_) {
                    return String(a);
                }
            }).join(' ');

            const entry = {
                time: new Date().toISOString(),
                level,
                message: text
            };
            this.logs.push(entry);
            if (this.logs.length > MAX_LOGS) {
                this.logs.shift();
            }
            if (this.io) {
                this.io.to('admin').emit('system_log', entry);
            }
        };

        console.log = (...args) => {
            origLog(...args);
            pushLog('info', args);
        };
        console.warn = (...args) => {
            origWarn(...args);
            pushLog('warn', args);
        };
        console.error = (...args) => {
            origError(...args);
            pushLog('error', args);
        };
    }

    clearLogs() {
        this.logs = [];
    }

    reloadEnv() {
        try {
            if (fs.existsSync(ENV_PATH)) {
                const parsed = dotenv.parse(fs.readFileSync(ENV_PATH, 'utf8'));
                for (const [key, val] of Object.entries(parsed)) {
                    process.env[key] = val;
                }
            }
        } catch (e) {
            console.error('[System] Lỗi tải lại file .env:', e.message);
        }
    }

    getStatus() {
        const baseUrl = `http://localhost:${this.port}`;
        return {
            running: this.running,
            transitioning: this.transitioning,
            port: this.port,
            startedAt: this.startedAt,
            ngrokUrl: this.ngrokUrl,
            webhookUrl: this.ngrokUrl ? `${this.ngrokUrl}/api/apibank/webhook` : null,
            ngrokError: this.ngrokError,
            groqStatus: this.groqStatus,
            likePollerRunning: likeService.isLikePollerRunning(),
            countdownRunning: Boolean(this.countdownInterval),
            widgets: {
                alert: `${baseUrl}/alert/index.html`,
                goal: `${baseUrl}/goal/index.html`,
                countdown: `${baseUrl}/countdown/index.html`,
                like: `${baseUrl}/like/index.html`,
                decor: `${baseUrl}/decor/index.html`,
                predict: `${baseUrl}/predict/index.html`,
                leaderboard: `${baseUrl}/predict/leaderboard.html`,
                emoji: `${baseUrl}/emoji/index.html`
            }
        };
    }

    emitStatus() {
        if (this.io) {
            this.io.to('admin').emit('system_status', this.getStatus());
        }
    }

    startCountdownTick() {
        this.stopCountdownTick();
        try {
            if (fs.existsSync(COUNTDOWN_PATH)) {
                const cdData = JSON.parse(fs.readFileSync(COUNTDOWN_PATH, 'utf8'));
                cdData.real_start_time = new Date().toISOString();
                fs.writeFileSync(COUNTDOWN_PATH, JSON.stringify(cdData, null, 2), 'utf8');
                if (this.io) {
                    this.io.emit('update_countdown', cdData);
                }
            }

            const parseTime = (str) => {
                const parts = (str || '00:00:00').split(':').map(Number);
                return (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);
            };
            const formatTime = (totalSec) => {
                const h = Math.floor(totalSec / 3600);
                const m = Math.floor((totalSec % 3600) / 60);
                const s = Math.floor(totalSec % 60);
                return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
            };

            this.countdownInterval = setInterval(() => {
                try {
                    if (fs.existsSync(COUNTDOWN_PATH)) {
                        const cdData = JSON.parse(fs.readFileSync(COUNTDOWN_PATH, 'utf8'));
                        if (cdData.real_start_time) {
                            const endSec = parseTime(cdData.end);
                            const realStart = new Date(cdData.real_start_time).getTime();
                            const now = Date.now();
                            const elapsed = Math.floor((now - realStart) / 1000);

                            if (elapsed >= 60) {
                                const newRemainingSec = Math.max(0, endSec - elapsed);
                                cdData.end = formatTime(newRemainingSec);
                                cdData.real_start_time = new Date(now).toISOString();
                                fs.writeFileSync(COUNTDOWN_PATH, JSON.stringify(cdData, null, 2), 'utf8');
                                if (this.io) {
                                    this.io.emit('update_countdown', cdData);
                                }
                            }
                        }
                    }
                } catch (_) {}
            }, 60000);
            console.log('⏱️ Đã bật bộ đếm Subathon Countdown.');
        } catch (e) {
            console.error('[Countdown Init Error]:', e.message);
        }
    }

    stopCountdownTick() {
        if (this.countdownInterval) {
            clearInterval(this.countdownInterval);
            this.countdownInterval = null;
        }
    }

    async checkGroqConnection() {
        try {
            if (!fs.existsSync(ALERT_CONFIG_PATH)) {
                this.groqStatus = { state: 'off', message: 'Không tìm thấy config.json' };
                return;
            }
            const configData = JSON.parse(fs.readFileSync(ALERT_CONFIG_PATH, 'utf8'));
            if (!configData.enable_ai_parsing) {
                this.groqStatus = { state: 'off', message: 'Đang tắt (dùng Regex)' };
                console.log('ℹ️  Tính năng AI Parsing đang tắt (Sử dụng cắt chữ Regex truyền thống).');
                return;
            }

            console.log('🤖 Đang kiểm tra kết nối AI Parsing...');
            this.groqStatus = await aiParserService.checkActiveProvider();
            if (this.groqStatus.state === 'ok') {
                console.log(`✅ AI PARSING KẾT NỐI THÀNH CÔNG! (${this.groqStatus.message})`);
            } else if (this.groqStatus.state === 'warn') {
                console.warn(`⚠️  ${this.groqStatus.message}`);
            } else {
                console.error(`❌ LỖI KẾT NỐI AI: ${this.groqStatus.message}`);
            }
        } catch (e) {
            this.groqStatus = { state: 'error', message: e.message };
            console.error('❌ Lỗi khi kiểm tra AI config:', e.message);
        }
    }

    async start() {
        if (this.running || this.transitioning) {
            return this.getStatus();
        }

        this.transitioning = true;
        this.ngrokError = null;
        this.emitStatus();

        try {
            this.reloadEnv();
            console.log('🚀 Đang khởi động hệ thống Donation Alert...');

            // 1. Bật Like Poller, Countdown, Goal Subathon & YouTube Live Chat Top 1
            likeService.startLikePoller(this.io);
            this.startCountdownTick();
            streamGoalService.startSubathonServices(this.io);
            youtubeChatService.startChatPoller(this.io);

            // 2. Kiểm tra kết nối Groq AI
            await this.checkGroqConnection();

            // 3. Khởi tạo đường hầm Ngrok
            try {
                console.log('🌐 Đang khởi tạo đường hầm Ngrok...');
                const ngrokOptions = {
                    addr: Number(this.port) || 3000,
                    authtoken: process.env.NGROK_AUTHTOKEN || undefined
                };
                if (process.env.NGROK_DOMAIN && process.env.NGROK_DOMAIN.trim() !== '') {
                    ngrokOptions.domain = process.env.NGROK_DOMAIN.trim();
                }

                this.ngrokListener = await ngrok.connect(ngrokOptions);
                this.ngrokUrl = this.ngrokListener.url();
                console.log(`✅ NGROK ĐÃ KẾT NỐI THÀNH CÔNG! Link Webhook: ${this.ngrokUrl}/api/apibank/webhook`);
            } catch (error) {
                this.ngrokUrl = null;
                this.ngrokError = error.message;
                console.error('❌ Lỗi khi khởi tạo Ngrok:', error.message);
                console.error('Hãy kiểm tra lại NGROK_AUTHTOKEN hoặc xem Ngrok có đang chạy ở nơi khác không.');
            }

            this.running = true;
            this.startedAt = new Date().toISOString();
            console.log('✅ Hệ thống đã sẵn sàng nhận donate!');
        } finally {
            this.transitioning = false;
            this.emitStatus();
        }

        return this.getStatus();
    }

    async stop() {
        if (!this.running && !this.transitioning && !this.ngrokListener) {
            return this.getStatus();
        }

        this.transitioning = true;
        this.emitStatus();

        try {
            console.log('⏹️ Đang dừng hệ thống...');
            likeService.stopLikePoller();
            this.stopCountdownTick();
            streamGoalService.stopSubathonServices(this.io);
            youtubeChatService.stopChatPoller();
            webhookController.stopTtsDaemon();

            try {
                if (this.ngrokListener && typeof this.ngrokListener.close === 'function') {
                    await this.ngrokListener.close();
                }
                await ngrok.disconnect();
            } catch (e) {
                console.warn('[Ngrok] Lỗi nhẹ khi đóng tunnel:', e.message);
            }

            this.ngrokListener = null;
            this.ngrokUrl = null;
            this.ngrokError = null;
            this.running = false;
            this.startedAt = null;
            this.groqStatus = { state: 'idle', message: 'Đã dừng' };
            console.log('⏹️ Đã dừng toàn bộ dịch vụ.');
        } finally {
            this.transitioning = false;
            this.emitStatus();
        }

        return this.getStatus();
    }
}

module.exports = new SystemManager();
