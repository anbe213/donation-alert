const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const db = require('../db/database');
const streamGoalService = require('../services/streamGoalService');

// Hàng đợi xử lý tuần tự cho các tác vụ nền (AI parsing, VieNeu-TTS, cập nhật goal/countdown)
// giúp tránh xung đột ghi file JSON và tránh chạy nhiều tiến trình Python TTS cùng lúc
let donationProcessingQueue = Promise.resolve();

const enqueueDonationTask = (taskFn) => {
    donationProcessingQueue = donationProcessingQueue
        .then(() => taskFn())
        .catch((err) => {
            console.error('[Webhook Queue] Lỗi khi xử lý tác vụ nền:', err);
        });
};

// Hàm đọc cấu hình từ public/alert/config.json
const loadAlertConfig = () => {
    const config = {
        enableAiParsing: false,
        showLog: true,
        ttsViTemplate: "{name} đã ném vào mặt bạn {amount} đồng với lời nhắn {message}",
        ttsEnTemplate: "{name} sent you {amount} with message {message}",
        enableVieneu: true,
        vieneuVoice: "Ngọc Trân",
        ttsVolume: 1,
        enableAlertSound: true,
        alertSoundFile: "assets/donate_sound.wav",
        alertSoundVolume: 1,
        rainDensity: 1,
        rainTiers: { tier1_min: 0, tier2_min: 20000, tier3_min: 50000, tier4_min: 100000 }
    };

    try {
        const configPath = path.join(__dirname, '../public/alert/config.json');
        const fileContent = fs.readFileSync(configPath, 'utf8');
        const configData = JSON.parse(fileContent);

        if (configData.showLog !== undefined) config.showLog = configData.showLog;
        if (configData.tts_vietnamese) config.ttsViTemplate = configData.tts_vietnamese;
        if (configData.tts_english) config.ttsEnTemplate = configData.tts_english;
        if (configData.enable_vieneu_tts !== undefined) config.enableVieneu = configData.enable_vieneu_tts;
        if (configData.vieneu_voice) config.vieneuVoice = configData.vieneu_voice;
        if (configData.tts_volume !== undefined && configData.tts_volume !== null && !Number.isNaN(Number(configData.tts_volume))) {
            config.ttsVolume = Math.min(1, Math.max(0, Number(configData.tts_volume)));
        }
        if (configData.enable_alert_sound !== undefined) config.enableAlertSound = configData.enable_alert_sound;
        if (configData.alert_sound_file) config.alertSoundFile = configData.alert_sound_file;
        if (configData.alert_sound_volume !== undefined && configData.alert_sound_volume !== null && !Number.isNaN(Number(configData.alert_sound_volume))) {
            config.alertSoundVolume = Math.min(1, Math.max(0, Number(configData.alert_sound_volume)));
        }
        if (configData.rain_density !== undefined) config.rainDensity = configData.rain_density;
        if (configData.rain_tiers) config.rainTiers = configData.rain_tiers;
        if (configData.enable_ai_parsing !== undefined) config.enableAiParsing = configData.enable_ai_parsing;
    } catch (e) {
        console.error('[Webhook] Không thể đọc file config.json, dùng mặc định.');
    }

    return config;
};

// ===== Persistent VieNeu-TTS Python Daemon (nạp mô hình 1 lần, các lần sau chỉ ~1-2s) =====
const RES_PREFIX = 'VIENEU_RES:';
let ttsProc = null;
let ttsReady = false;
let ttsReadyPromise = null;
let ttsStdoutBuf = '';
let ttsStderrTail = '';
let ttsReqSeq = 0;
let ttsPending = null; // { id, resolve, timer }

const stopTtsDaemon = () => {
    ttsReady = false;
    ttsReadyPromise = null;
    if (ttsPending) {
        clearTimeout(ttsPending.timer);
        const p = ttsPending;
        ttsPending = null;
        p.resolve({ status: -1, stdout: '', stderr: ttsStderrTail, error: new Error('VieNeu-TTS daemon đã dừng') });
    }
    if (ttsProc) {
        try { ttsProc.kill(); } catch (_) {}
        ttsProc = null;
    }
};

const ensureTtsDaemon = (startupTimeoutMs = 60000) => {
    if (ttsProc && ttsReady) {
        return Promise.resolve();
    }
    if (ttsReadyPromise) {
        return ttsReadyPromise;
    }

    ttsReadyPromise = new Promise((resolve, reject) => {
        ttsStdoutBuf = '';
        ttsStderrTail = '';
        console.log('[VieNeu-TTS] Đang khởi động worker nền & nạp mô hình lần đầu (chỉ nạp 1 lần)...');

        const child = spawn('python', ['-u', 'tts_worker.py', '--daemon'], {
            cwd: path.join(__dirname, '..')
        });
        ttsProc = child;

        let settled = false;
        const finishReady = (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(startTimer);
            if (err) {
                ttsReady = false;
                ttsReadyPromise = null;
                try { child.kill(); } catch (_) {}
                if (ttsProc === child) ttsProc = null;
                reject(err);
            } else {
                ttsReady = true;
                console.log('[VieNeu-TTS] ✅ Worker nền đã nạp mô hình xong và sẵn sàng!');
                resolve();
            }
        };

        const startTimer = setTimeout(() => {
            finishReady(new Error(`Timeout nạp mô hình VieNeu-TTS sau ${startupTimeoutMs}ms`));
        }, startupTimeoutMs);

        child.stdout.on('data', (chunk) => {
            ttsStdoutBuf += chunk.toString('utf8');
            let nl;
            while ((nl = ttsStdoutBuf.indexOf('\n')) !== -1) {
                const line = ttsStdoutBuf.slice(0, nl).trim();
                ttsStdoutBuf = ttsStdoutBuf.slice(nl + 1);
                if (!line.startsWith(RES_PREFIX)) continue;

                let msg;
                try {
                    msg = JSON.parse(line.slice(RES_PREFIX.length));
                } catch (_) {
                    continue;
                }

                if (msg.ready !== undefined && !settled) {
                    if (msg.ready) finishReady(null);
                    else finishReady(new Error(msg.error || 'Khởi tạo VieNeu-TTS thất bại'));
                } else if (ttsPending && msg.id === ttsPending.id) {
                    const p = ttsPending;
                    ttsPending = null;
                    clearTimeout(p.timer);
                    if (msg.ok) {
                        p.resolve({ status: 0, stdout: '', stderr: '', error: null });
                    } else {
                        p.resolve({ status: 1, stdout: '', stderr: msg.error || 'Lỗi sinh âm thanh', error: new Error(msg.error || 'Lỗi sinh âm thanh') });
                    }
                }
            }
        });

        child.stderr.on('data', (chunk) => {
            ttsStderrTail = (ttsStderrTail + chunk.toString('utf8')).slice(-800);
        });

        child.on('error', (err) => {
            finishReady(err);
            if (ttsProc === child) stopTtsDaemon();
        });

        child.on('close', (code) => {
            if (!settled) {
                finishReady(new Error(`Worker VieNeu-TTS thoát sớm (mã ${code}): ${ttsStderrTail.trim()}`));
            }
            if (ttsProc === child) {
                ttsProc = null;
                ttsReady = false;
                ttsReadyPromise = null;
                if (ttsPending) {
                    const p = ttsPending;
                    ttsPending = null;
                    clearTimeout(p.timer);
                    p.resolve({ status: code ?? -1, stdout: '', stderr: ttsStderrTail, error: new Error(`Worker VieNeu-TTS bị đóng đột ngột (mã ${code})`) });
                }
            }
        });
    });

    return ttsReadyPromise;
};

// Hàm gọi Python VieNeu-TTS bất đồng bộ qua worker nền (không block Node.js event loop)
const runPythonTts = async (text, outputFilePath, voice, timeoutMs = 45000) => {
    try {
        await ensureTtsDaemon(60000);
    } catch (err) {
        return { status: -1, stdout: '', stderr: ttsStderrTail, error: err };
    }

    return new Promise((resolve) => {
        const id = ++ttsReqSeq;
        const timer = setTimeout(() => {
            if (ttsPending && ttsPending.id === id) {
                ttsPending = null;
                stopTtsDaemon(); // Khởi động lại worker ở lần sau nếu bị treo
                resolve({ status: -1, stdout: '', stderr: ttsStderrTail, error: new Error(`Timeout sinh giọng sau ${timeoutMs}ms`) });
            }
        }, timeoutMs);

        ttsPending = { id, resolve, timer };

        try {
            ttsProc.stdin.write(JSON.stringify({ id, text, output: outputFilePath, voice }) + '\n');
        } catch (err) {
            clearTimeout(timer);
            ttsPending = null;
            stopTtsDaemon();
            resolve({ status: -1, stdout: '', stderr: '', error: err });
        }
    });
};

// Hàm kiểm tra chữ ký webhook của APIBank
const verifyWebhookSignature = (secret, timestamp, rawBody, signature) => {
    if (!secret || !timestamp || !rawBody || !signature) return false;
    
    // Payload theo chuẩn APIBank: timestamp + "." + raw_body
    const payload = `${timestamp}.${rawBody}`;
    
    // Tính HMAC-SHA256 dưới dạng hex
    const hmac = crypto.createHmac('sha256', secret);
    const expectedSignature = hmac.update(payload).digest('hex');

    const expectedBuf = Buffer.from(expectedSignature, 'utf8');
    const actualBuf = Buffer.from(String(signature), 'utf8');
    if (expectedBuf.length !== actualBuf.length) return false;

    return crypto.timingSafeEqual(expectedBuf, actualBuf);
};

// Trích xuất JSON an toàn từ phản hồi LLM (xử lý thẻ <think>...</think> của Qwen3 và text thừa)
const parseAiJsonResponse = (rawText) => {
    if (!rawText || typeof rawText !== 'string') {
        throw new Error('Phản hồi AI rỗng');
    }

    // 1. Loại bỏ block suy luận <think>...</think> (cả trường hợp chưa kịp đóng thẻ)
    let cleaned = rawText
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/<think>[\s\S]*$/gi, '')
        .replace(/```json/gi, '')
        .replace(/```/g, '')
        .trim();

    // 2. Thử parse trực tiếp trước
    try {
        return JSON.parse(cleaned);
    } catch (_) {
        // 3. Trích xuất khối JSON {...} đầu tiên hợp lệ nếu AI kèm lời dẫn/giải thích
        const firstBrace = cleaned.indexOf('{');
        const lastBrace = cleaned.lastIndexOf('}');
        if (firstBrace !== -1 && lastBrace > firstBrace) {
            const candidate = cleaned.slice(firstBrace, lastBrace + 1);
            return JSON.parse(candidate);
        }
        throw new Error(`Không tìm thấy JSON hợp lệ trong phản hồi AI: "${cleaned.slice(0, 160)}"`);
    }
};

// Dọn dẹp file tts_*.wav cũ quá 3 phút & sinh giọng đọc VieNeu-TTS (dùng chung cho Donate thật và Test Alert)
const generateDonationTts = async (donationInfo, alertConfig) => {
    const { ttsViTemplate, enableVieneu, vieneuVoice } = alertConfig;

    // Dọn dẹp các file âm thanh TTS cũ (rác)
    const assetsDir = path.join(__dirname, '../public/alert/assets');
    try {
        fs.readdirSync(assetsDir).forEach(file => {
            if (file.startsWith('tts_') && file.endsWith('.wav')) {
                const filePath = path.join(assetsDir, file);
                const stats = fs.statSync(filePath);
                if (Date.now() - stats.mtimeMs > 3 * 60 * 1000) {
                    fs.unlinkSync(filePath);
                }
            }
        });
    } catch (e) {
        console.error('[Cleanup] Lỗi dọn dẹp file cũ:', e.message);
    }

    if (!enableVieneu || !(donationInfo.amount > 0)) {
        return null;
    }

    const nameStr = donationInfo.account_no;
    const amountStrVi = donationInfo.amount.toString();
    const msgStr = (donationInfo.description || "").replace(/\[.*?\]/g, '').trim();

    const textWithoutMsg = ttsViTemplate
        .replace(/\s*(với\s*lời\s*nhắn|với\s*nội\s*dung)?\s*\{message\}/gi, '')
        .replace('{name}', () => nameStr)
        .replace('{amount}', () => amountStrVi)
        .trim();

    const textWithMsg = ttsViTemplate
        .replace('{name}', () => nameStr)
        .replace('{amount}', () => amountStrVi)
        .replace('{message}', () => msgStr);

    const hasValidMessage = Boolean(msgStr && msgStr !== 'Không có lời nhắn' && msgStr.trim() !== '');
    const primaryText = hasValidMessage ? textWithMsg : textWithoutMsg;
    const safePrimaryText = primaryText.replace(/["\r\n]/g, ' ').replace(/\s+/g, ' ').trim();

    try {
        const fileName = `tts_${Date.now()}.wav`;
        const outputFilePath = path.join(assetsDir, fileName);

        console.log(`[VieNeu-TTS] Đang gọi Python sinh giọng đọc offline: "${safePrimaryText}" (Giọng: ${vieneuVoice})`);
        let pyResult = await runPythonTts(safePrimaryText, outputFilePath, vieneuVoice, 45000);

        if ((pyResult.status !== 0 || !fs.existsSync(outputFilePath)) && hasValidMessage) {
            const reason = pyResult.error?.message || pyResult.stderr || pyResult.stdout || `mã lỗi ${pyResult.status}`;
            try {
                if (fs.existsSync(outputFilePath)) fs.unlinkSync(outputFilePath);
            } catch (_) {}
            const safeFallbackText = textWithoutMsg.replace(/["\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
            console.warn(`[VieNeu-TTS] Lỗi khi sinh giọng có lời nhắn (${reason}). Tự động thử lại bằng mẫu câu bỏ lời nhắn: "${safeFallbackText}"`);
            pyResult = await runPythonTts(safeFallbackText, outputFilePath, vieneuVoice, 30000);
        }

        if (pyResult.status === 0 && fs.existsSync(outputFilePath)) {
            console.log(`[VieNeu-TTS] Tạo thành công! File: ${fileName}`);
            return `assets/${fileName}`;
        }
        console.error(`[VieNeu-TTS] Không thể sinh âm thanh VieNeu (mã lỗi ${pyResult.status}):`, pyResult.stderr || pyResult.stdout || pyResult.error?.message);
    } catch (err) {
        console.error('[VieNeu-TTS] Ngoại lệ khi gọi sinh giọng đọc:', err.message);
    }
    return null;
};

// Kiểm tra và trả về đường dẫn âm thanh báo donate nếu tồn tại
const resolveAlertSoundUrl = (alertConfig) => {
    if (!alertConfig.enableAlertSound) return null;
    let rel = String(alertConfig.alertSoundFile || 'assets/donate_sound.wav').trim().replace(/^\/+/, '');
    if (!rel) return null;
    let fullPath = path.join(__dirname, '../public/alert', rel);
    if (!fs.existsSync(fullPath) && !rel.startsWith('assets/')) {
        const altRel = `assets/${rel}`;
        const altFull = path.join(__dirname, '../public/alert', altRel);
        if (fs.existsSync(altFull)) {
            rel = altRel;
            fullPath = altFull;
        }
    }
    if (!fs.existsSync(fullPath)) {
        console.warn(`[Alert Sound] ⚠️ Không tìm thấy file âm thanh báo donate tại: ${fullPath}`);
        return null;
    }
    return rel;
};

// Hàm xử lý nền sau khi đã phản hồi HTTP 200 cho APIBank
const processDonationInBackground = async (tx, currentEventId, io, alertConfig) => {
    const {
        enableAiParsing,
        ttsViTemplate,
        enableVieneu,
        vieneuVoice,
        rainDensity,
        rainTiers
    } = alertConfig;
    const groqApiKey = process.env.GROQ_API_KEY || '';

    // --- HÀM 1: Dọn dẹp nội dung bằng Regex (Fallback truyền thống) ---
    const extractMessageAndSenderFallback = (desc) => {
        let result = { message: 'Không có lời nhắn', senderName: 'Người xem ẩn danh' };
        if (!desc) return result;
        
        // Tìm tên người gửi
        const threeWordsMatch = desc.match(/\b([A-Z]+(?:\s+[A-Z]+){2,5})\b/);
        const twoWordsMatch = desc.match(/\b([A-Z]+(?:\s+[A-Z]+){1})\b/);
        
        if (threeWordsMatch) {
            result.senderName = threeWordsMatch[1].trim();
        } else if (twoWordsMatch) {
            let name = twoWordsMatch[1].trim();
            if (!name.startsWith('CT ')) {
                result.senderName = name;
            }
        }

        // Lọc tin nhắn
        const parts = desc.split('.');
        let validMsgParts = [];

        for (let i = 0; i < parts.length; i++) {
            const p = parts[i].trim();
            if (!p) continue;
            if (i === 0) continue;
            if (/^\d+$/.test(p)) continue;
            if (!p.includes(' ') && p.length > 8) continue;

            const pLower = p.toLowerCase();
            if (pLower.includes('ct tu') || pLower.includes('chuyen tien tu') || pLower.includes('nhan tu')) {
                continue;
            }
            validMsgParts.push(p);
        }

        if (validMsgParts.length > 0) {
            result.message = validMsgParts.join('. ').trim();
        }

        return result;
    };

    // --- HÀM 2: Dọn dẹp nội dung bằng AI (Groq API) kết hợp Fallback ---
    const extractMessageAndSenderAI = async (desc) => {
        if (!desc) return { message: 'Không có lời nhắn', senderName: 'Người xem ẩn danh' };

        if (enableAiParsing && groqApiKey && groqApiKey !== "YOUR_GROQ_API_KEY_HERE") {
            const groqModel = process.env.GROQ_MODEL || 'qwen/qwen3.8-27b';
            const prompt = `Bạn là một trợ lý ảo chuyên trích xuất dữ liệu giao dịch ngân hàng.
Nhiệm vụ của bạn: Đọc chuỗi 'description' từ ngân hàng, trích xuất 'Tên người gửi' và 'Nội dung chuyển khoản'.
Bạn phải khôi phục dấu tiếng Việt cho tên và nội dung sao cho hợp lý nhất theo ngữ cảnh. Loại bỏ tất cả các mã giao dịch, số điện thoại, chữ rác của hệ thống (như 'NHAN TU', 'TRACE', 'ND', 'qua MoMo', 'FT...'). Lưu ý, phía sau 'ND' thường ngay lập tức sẽ là nội dung chuyển khoản, tuy nhiên nội dung chuyển khoản sẽ không kéo dài đến hết chuỗi mà sẽ dừng lại ở giữa rồi ngay sau đó sẽ tiếp tục là chữ rác của hệ thống. Nếu nội dung chỉ chứa tên người gửi và mã rác, hãy để nội dung là rỗng.
CHỈ trả về định dạng JSON duy nhất, không giải thích gì thêm:
{ "sender_name": "Tên Đã Có Dấu", "message": "Nội dung đã có dấu" }

Description: ${JSON.stringify(String(desc))}`;

            const maxAttempts = 2;
            for (let attempt = 1; attempt <= maxAttempts; attempt++) {
                try {
                    console.log(`[AI Parsing] Đang gửi yêu cầu lên Groq API (${groqModel}, lần ${attempt}/${maxAttempts})...`);

                    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
                        method: 'POST',
                        headers: {
                            'Authorization': `Bearer ${groqApiKey}`,
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({
                            model: groqModel,
                            messages: [{ role: 'user', content: prompt }],
                            temperature: 0.1
                        }),
                        signal: AbortSignal.timeout(10000)
                    });

                    if (!response.ok) {
                        const errBody = await response.text().catch(() => '');
                        throw new Error(`Groq API error! status: ${response.status}${errBody ? ` - ${errBody.slice(0, 200)}` : ''}`);
                    }

                    const responseData = await response.json();
                    const rawContent = responseData?.choices?.[0]?.message?.content;
                    const aiResult = parseAiJsonResponse(rawContent);
                    console.log("[AI Parsing] Thành công:", aiResult);

                    // Xử lý logic nếu AI trả rỗng thì dùng fallback text mặc định
                    const finalName = typeof aiResult.sender_name === 'string' && aiResult.sender_name.trim() !== ""
                        ? aiResult.sender_name.trim()
                        : 'Người xem ẩn danh';
                    const finalMsg = typeof aiResult.message === 'string' && aiResult.message.trim() !== ""
                        ? aiResult.message.trim()
                        : 'Không có lời nhắn';

                    return { senderName: finalName, message: finalMsg };
                } catch (e) {
                    console.error(`[AI Parsing] Lỗi lần ${attempt}/${maxAttempts}:`, e.message);
                    if (attempt < maxAttempts) {
                        await new Promise((resolve) => setTimeout(resolve, 800));
                    }
                }
            }

            console.warn("[AI Parsing] Hết lượt thử Groq API, tự động Fallback về Regex truyền thống.");
            return extractMessageAndSenderFallback(desc);
        } else {
            return extractMessageAndSenderFallback(desc);
        }
    };

    const extractedData = await extractMessageAndSenderAI(tx.description || tx.content);

    const donationInfo = {
        event_id: currentEventId,
        bank_code: tx.bank_code || 'APIBANK',
        account_no: extractedData.senderName, // Gán tên người gửi vào đây để hiển thị lên màn hình
        amount: parseInt(tx.amount, 10) || parseInt(tx.signed_amount, 10) || 0,
        description: extractedData.message,
        transaction_date: tx.happened_at || new Date().toISOString()
    };

    // Tính toán item rơi dựa vào số tiền
    let rainItem = 1;
    if (donationInfo.amount >= rainTiers.tier4_min) rainItem = 4;
    else if (donationInfo.amount >= rainTiers.tier3_min) rainItem = 3;
    else if (donationInfo.amount >= rainTiers.tier2_min) rainItem = 2;
    donationInfo.rain_item = rainItem;
    donationInfo.rain_density = rainDensity;

    // Gắn âm thanh báo donate đầu vào & âm lượng riêng biệt
    donationInfo.alert_sound_volume = alertConfig.alertSoundVolume;
    donationInfo.tts_volume = alertConfig.ttsVolume;
    const alertSoundUrl = resolveAlertSoundUrl(alertConfig);
    if (alertSoundUrl) {
        donationInfo.alert_sound_url = alertSoundUrl;
    }

    // Sinh giọng đọc AI Text-To-Speech (VieNeu-TTS) bất đồng bộ
    const ttsUrl = await generateDonationTts(donationInfo, alertConfig);
    if (ttsUrl) {
        donationInfo.local_tts_url = ttsUrl;
    }

    console.log(`[Webhook] Phân tích số tiền: ${donationInfo.amount}đ, Tin nhắn: "${donationInfo.description}"`);

    if (donationInfo.amount > 0) {
        await db.saveDonation(donationInfo);
        io.emit('new_donation', donationInfo);
        console.log(`[Webhook] => NHẬN DONATE THÀNH CÔNG: ${donationInfo.amount}đ`);

        // --- Cập nhật Donation Goal / Stream Time Subathon ---
        try {
            streamGoalService.applyDonation(donationInfo.amount, io);
        } catch (err) {
            console.error('[Webhook] Lỗi cập nhật goal.json:', err.message);
        }
        
        // --- Cập nhật Subathon Countdown ---
        try {
            const cdPath = path.join(__dirname, '../public/countdown/countdown.json');
            if (fs.existsSync(cdPath)) {
                let cdData = JSON.parse(fs.readFileSync(cdPath, 'utf8'));
                
                let incrementPerHundred = parseFloat(cdData.incrementPerHundred) || 0;
                if (incrementPerHundred > 0 && donationInfo.amount > 0) {
                    
                    // Parse time "HH:MM:SS" -> seconds
                    const parseTime = (str) => {
                        const parts = (str || "00:00:00").split(':').map(Number);
                        return (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);
                    };
                    // Format seconds -> "HH:MM:SS"
                    const formatTime = (totalSec) => {
                        let h = Math.floor(totalSec / 3600);
                        let m = Math.floor((totalSec % 3600) / 60);
                        let s = Math.floor(totalSec % 60);
                        return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
                    };
                    
                    let addedMinutes = (donationInfo.amount / 100000) * incrementPerHundred;
                    let addedSeconds = Math.floor(addedMinutes * 60);
                    
                    let endSeconds = parseTime(cdData.end);
                    endSeconds += addedSeconds;
                    
                    // Kiểm tra giới hạn (limit)
                    if (cdData.limit && cdData.limit.trim() !== "") {
                        let limitSeconds = parseTime(cdData.limit);
                        if (endSeconds > limitSeconds) {
                            endSeconds = limitSeconds;
                        }
                    }
                    
                    cdData.end = formatTime(endSeconds);
                    
                    // Lưu lại file
                    fs.writeFileSync(cdPath, JSON.stringify(cdData, null, 2), 'utf8');
                    // Báo cho Frontend
                    io.emit('update_countdown', cdData);
                    console.log(`[Webhook] Đã cộng thêm ${addedMinutes.toFixed(2)} phút vào Countdown! (End mới: ${cdData.end})`);
                }
            }
        } catch (err) {
            console.error('[Webhook] Lỗi cập nhật countdown.json:', err.message);
        }

    } else {
        console.log(`[Webhook] => Bỏ qua vì số tiền = 0 hoặc không tìm thấy trường số tiền.`);
    }
};

// Hàm xử lý chính
const handleWebhook = async (req, res) => {
    // 1. Xác thực nhanh và phản hồi HTTP 200 ngay lập tức (đảm bảo luôn dưới ngưỡng 12s của APIBank),
    // sau đó đẩy phần xử lý nặng (AI Parsing, VieNeu-TTS, DB, Socket.io) vào hàng đợi nền bất đồng bộ.
    try {
        const timestamp = req.headers['x-apibank-timestamp'];
        const signature = req.headers['x-apibank-signature'];
        const eventId = req.headers['x-apibank-event-id'];
        
        // 2. Xác minh Timestamp (không lệch quá 300 giây = 5 phút)
        if (!timestamp) {
            console.log(`[Webhook] Từ chối request vì thiếu header x-apibank-timestamp.`);
            return res.status(400).send('Missing timestamp');
        }
        
        const currentTime = Math.floor(Date.now() / 1000);
        const parsedTimestamp = Number(timestamp);
        if (!Number.isFinite(parsedTimestamp) || Math.abs(currentTime - parsedTimestamp) > 300) {
            console.log(`[Webhook] Từ chối request vì timestamp không hợp lệ hoặc quá hạn.`);
            return res.status(400).send('Invalid or expired timestamp');
        }

        // 3. Xác minh Chữ ký (Signature)
        // rawBody được lấy từ middleware express.json() verify ở server.js
        const rawBody = req.rawBody ? req.rawBody.toString('utf8') : '';
        const secret = process.env.WEBHOOK_SECRET;

        if (!secret) {
            console.error('[Webhook] LỖI: Chưa cấu hình WEBHOOK_SECRET trong file .env');
            return res.status(500).send('Server configuration error');
        }

        if (!verifyWebhookSignature(secret, timestamp, rawBody, signature)) {
            console.log(`[Webhook] Chữ ký không hợp lệ! Có thể là request giả mạo.`);
            return res.status(401).send('Invalid signature');
        }

        // 4. Parse JSON & đọc config
        let data;
        try {
            data = JSON.parse(rawBody);
        } catch (parseErr) {
            console.log(`[Webhook] Từ chối request vì JSON không hợp lệ:`, parseErr.message);
            return res.status(400).send('Invalid JSON');
        }
        const alertConfig = loadAlertConfig();

        // In ra toàn bộ dữ liệu để "bắt bệnh" nếu showLog được bật
        if (alertConfig.showLog) {
            const logStr = JSON.stringify(data, null, 2);
            console.log(`[Webhook] (DEBUG) Payload giải mã thành công:\n`, logStr);
            
            // Lưu ra file log để nghiên cứu
            try {
                const logFilePath = path.join(__dirname, '../payloads.log');
                const logEntry = `\n\n--- [${new Date().toISOString()}] ---\n${logStr}`;
                fs.appendFileSync(logFilePath, logEntry, 'utf8');
            } catch (err) {
                console.error('[Webhook] Không thể ghi file log payloads.log:', err.message);
            }
        }
        
        // 5. Chống trùng lặp (Idempotency) atomic bằng event_id
        const currentEventId = eventId || data.event_id;
        if (!currentEventId) {
             console.log(`[Webhook] Từ chối request vì thiếu event_id.`);
             return res.status(400).send('Missing event_id');
        }

        const isNewEvent = await db.tryMarkEventAsProcessed(currentEventId);
        if (!isNewEvent) {
            console.log(`[Webhook] Event ID ${currentEventId} đã được xử lý trước đó. Bỏ qua.`);
            return res.status(200).send('Already processed');
        }
        
        // Lấy đúng dữ liệu giao dịch từ cấu trúc của APIBank (data.data.transaction)
        const tx = (data.data && data.data.transaction) ? data.data.transaction : data;

        // --- Bỏ qua giao dịch TEST từ APIBank ---
        const rawDescTest = (tx.description || tx.content || '').toLowerCase();
        if (rawDescTest.includes('test webhook') || rawDescTest.includes('giao dịch thử nghiệm') || rawDescTest === 'test' || (tx.amount === 50000 && rawDescTest.includes('test'))) {
            console.log(`[Webhook] => Đã bỏ qua giao dịch TEST từ hệ thống APIBank (Không cộng vào Goal).`);
            return res.status(200).send('Success (Test Ignored)');
        }

        // 6. Lưu bản ghi sơ bộ vào SQLite trước khi trả HTTP 200 để tránh mất dữ liệu nếu server crash lúc chạy AI/TTS
        const rawAmount = parseInt(tx.amount, 10) || parseInt(tx.signed_amount, 10) || 0;
        if (rawAmount > 0) {
            await db.saveDonation({
                event_id: currentEventId,
                bank_code: tx.bank_code || 'APIBANK',
                account_no: 'Người xem ẩn danh',
                amount: rawAmount,
                description: tx.description || tx.content || 'Không có lời nhắn',
                transaction_date: tx.happened_at || new Date().toISOString()
            });
        }

        // 7. Trả HTTP 200 OK ngay lập tức cho APIBank trước khi chạy AI / TTS
        res.status(200).send('Success');

        // 8. Đưa tác vụ xử lý nặng vào hàng đợi nền
        const io = req.io;
        enqueueDonationTask(() => processDonationInBackground(tx, currentEventId, io, alertConfig));

    } catch (error) {
        console.error('[Webhook] Lỗi trong quá trình xử lý:', error);
        if (!res.headersSent) {
            // Trả 500 để APIBank retry lại sau
            res.status(500).send('Internal Server Error');
        }
    }
};

module.exports = {
    handleWebhook,
    loadAlertConfig,
    generateDonationTts,
    resolveAlertSoundUrl,
    stopTtsDaemon
};
