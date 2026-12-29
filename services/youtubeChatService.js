const likeService = require('./youtubeLikeService');
const predictService = require('./predictService');
const emojiService = require('./emojiService');

const MAX_SEEN_IDS = 2000;

let chatRunning = false;
let chatTimer = null;
let currentVideoId = '';
let apiKey = '';
let clientVersion = '2.20260101.00.00';
let continuation = '';

const seenIds = new Set();
let currentTop1 = null; // Chỉ đồng bộ người mang huy hiệu 👑 #1 chính chủ của YouTube Live Chat

function extractVideoId(input) {
    if (!input || typeof input !== 'string') return '';
    const trimmed = input.trim();
    if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
    const m1 = trimmed.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
    if (m1) return m1[1];
    const m2 = trimmed.match(/(?:youtu\.be\/|youtube\.com\/(?:live|embed|v|shorts)\/)([a-zA-Z0-9_-]{11})/);
    if (m2) return m2[1];
    return '';
}

// Kiểm tra xem tin nhắn có mang huy hiệu 👑 #1 (Top 1 bảng xếp hạng chính chủ YouTube) không
function hasYouTubeRank1Badge(renderer) {
    if (!renderer || typeof renderer !== 'object') return false;
    const badgeFields = [];
    if (Array.isArray(renderer.authorBadges)) badgeFields.push(...renderer.authorBadges);
    if (Array.isArray(renderer.beforeContentButtons)) badgeFields.push(...renderer.beforeContentButtons);
    if (badgeFields.length === 0) return false;

    const raw = JSON.stringify(badgeFields);
    // Chỉ khớp chính xác nhãn #1 / Hạng 1 / Rank 1 (tránh khớp nhầm mã màu hex như "#1a1a1a")
    if (/(?:"|\s)#1(?:"|\s)/i.test(raw)) return true;
    if (/\b(?:rank\s*1|hạng\s*1|top\s*1|leaderboard_rank_1)\b/i.test(raw)) return true;
    return false;
}

function getTopChatter() {
    return currentTop1;
}

function emitTopChatter(io) {
    if (io) {
        io.emit('update_top_chatter', currentTop1);
    }
}

function resetTopChatter(io) {
    seenIds.clear();
    currentTop1 = null;
    emitTopChatter(io);
    console.log('🔄 [ChatTop1] Đã reset Top 1 tương tác.');
}

function setTestTopChatter(name, avatar, io) {
    currentTop1 = {
        name: (name || 'Fan Cứng #1').trim(),
        avatar: (avatar || '/admin/bell-192.png').trim(),
        source: 'youtube_rank1'
    };
    emitTopChatter(io);
    return currentTop1;
}

async function initChatSession(videoId) {
    const url = `https://www.youtube.com/live_chat?is_popout=1&v=${encodeURIComponent(videoId)}`;
    const res = await fetch(url, {
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8'
        },
        signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) return false;
    const html = await res.text();

    const keyMatch = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/);
    const verMatch = html.match(/"clientVersion"\s*:\s*"([^"]+)"/);
    const contMatch = html.match(/"(?:invalidationContinuationData|timedContinuationData|reloadContinuationData)"\s*:\s*\{[^}]*"continuation"\s*:\s*"([^"]+)"/)
        || html.match(/"continuation"\s*:\s*"([^"]+)"/);

    if (!keyMatch || !contMatch) {
        return false;
    }

    apiKey = keyMatch[1];
    if (verMatch) clientVersion = verMatch[1];
    continuation = contMatch[1];
    currentVideoId = videoId;
    console.log(`💬 [ChatTop1] Đã kết nối YouTube Live Chat cho video ${videoId} (đồng bộ 👑 #1).`);
    return true;
}

function extractMessageText(renderer) {
    const runs = renderer?.message?.runs;
    if (!Array.isArray(runs)) return '';
    return runs
        .map((r) => {
            if (typeof r.text === 'string') return r.text;
            if (r.emoji && Array.isArray(r.emoji.shortcuts) && r.emoji.shortcuts.length > 0) {
                return r.emoji.shortcuts[0];
            }
            return '';
        })
        .join('')
        .trim();
}

function processChatActions(actions, io) {
    if (!Array.isArray(actions) || actions.length === 0) return;

    for (const action of actions) {
        const item = action?.addChatItemAction?.item;
        if (!item) continue;

        const renderer = item.liveChatTextMessageRenderer
            || item.liveChatPaidMessageRenderer
            || item.liveChatPaidStickerRenderer;
        if (!renderer) continue;

        const msgId = renderer.id;
        if (msgId) {
            if (seenIds.has(msgId)) continue;
            seenIds.add(msgId);
            if (seenIds.size > MAX_SEEN_IDS) {
                const firstKey = seenIds.values().next().value;
                seenIds.delete(firstKey);
            }
        }

        const name = renderer.authorName?.simpleText || '';
        const thumbs = renderer.authorPhoto?.thumbnails || [];
        const avatar = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : '';
        const channelId = renderer.authorExternalChannelId || name;
        const text = extractMessageText(renderer);

        // 1. Chuyển toàn bộ tin nhắn chat sang hệ thống Demon Points & Predict
        if (channelId && name) {
            predictService
                .handleChatMessage({ channelId, name, avatar, text }, io)
                .catch((err) => console.warn('[Predict] Lỗi xử lý tin nhắn chat:', err.message));
        }

        // 2. Kiểm tra từ khóa kích hoạt Emoji / GIF trên màn hình OBS
        if (text) {
            try {
                emojiService.handleChatMessage({ text, name }, io);
            } catch (err) {
                console.warn('[Emoji] Lỗi xử lý từ khóa chat:', err.message);
            }
        }

        // 3. Đồng bộ Top #1 bảng xếp hạng chính chủ của YouTube Live Chat
        if (!name || !hasYouTubeRank1Badge(renderer)) continue;

        if (!currentTop1 || currentTop1.name !== name || currentTop1.avatar !== avatar) {
            currentTop1 = { name, avatar, source: 'youtube_rank1' };
            console.log(`👑 [ChatTop1] Đồng bộ Top #1 YouTube: ${name}`);
            emitTopChatter(io);
        }
    }
}

async function pollChatOnce(io) {
    const likeCfg = likeService.getLikeConfig();
    const vid = extractVideoId(likeCfg.youtube_video_id);
    if (!vid) {
        return 15000;
    }

    if (vid !== currentVideoId || !continuation || !apiKey) {
        const ok = await initChatSession(vid);
        if (!ok) return 15000;
    }

    const res = await fetch(`https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
        },
        body: JSON.stringify({
            context: {
                client: {
                    clientName: 'WEB',
                    clientVersion
                }
            },
            continuation
        }),
        signal: AbortSignal.timeout(10000)
    });

    if (!res.ok) {
        continuation = '';
        return 10000;
    }

    const data = await res.json();
    const chatCont = data?.continuationContents?.liveChatContinuation;
    if (!chatCont) {
        continuation = '';
        return 12000;
    }

    processChatActions(chatCont.actions, io);

    const conts = chatCont.continuations || [];
    let nextToken = '';
    let timeoutMs = 5000;
    for (const c of conts) {
        const d = c.invalidationContinuationData || c.timedContinuationData || c.reloadContinuationData;
        if (d && d.continuation) {
            nextToken = d.continuation;
            if (d.timeoutMs) {
                timeoutMs = Math.min(10000, Math.max(3000, Number(d.timeoutMs)));
            }
            break;
        }
    }

    continuation = nextToken;
    return nextToken ? timeoutMs : 12000;
}

function startChatPoller(io) {
    if (chatRunning) return;
    chatRunning = true;

    const loop = async () => {
        if (!chatRunning) return;
        let waitMs = 8000;
        try {
            waitMs = await pollChatOnce(io);
        } catch (e) {
            console.warn('[ChatTop1] Lỗi nhẹ khi đọc Live Chat:', e.message);
            continuation = '';
            waitMs = 12000;
        } finally {
            if (chatRunning) {
                chatTimer = setTimeout(loop, waitMs);
            }
        }
    };

    chatTimer = setTimeout(loop, 4000);
}

function stopChatPoller() {
    chatRunning = false;
    if (chatTimer) {
        clearTimeout(chatTimer);
        chatTimer = null;
    }
    continuation = '';
}

module.exports = {
    getTopChatter,
    resetTopChatter,
    setTestTopChatter,
    startChatPoller,
    stopChatPoller
};
