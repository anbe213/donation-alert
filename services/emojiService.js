const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
const EMOJI_CONFIG_PATH = path.join(ROOT_DIR, 'public/emoji/emoji.json');
const EMOJI_ASSETS_DIR = path.join(ROOT_DIR, 'public/emoji/assets');

const ALLOWED_MIME_EXT = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/svg+xml': 'svg'
};

const MAX_ASSET_BYTES = 8 * 1024 * 1024; // 8MB

function normalizeItem(raw = {}) {
    const effect = raw.effect === 'buzzing' ? 'buzzing' : 'falling';
    const mediaType = raw.mediaType === 'emoji' ? 'emoji' : 'image';
    const size = Math.max(32, Math.min(420, parseInt(raw.size, 10) || 110));
    const count = Math.max(1, Math.min(12, parseInt(raw.count, 10) || 1));
    return {
        id: String(raw.id || `em_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
        keyword: String(raw.keyword || '').trim(),
        mediaType,
        src: String(raw.src || '').trim(),
        effect,
        size,
        count
    };
}

function getConfig() {
    try {
        if (fs.existsSync(EMOJI_CONFIG_PATH)) {
            const parsed = JSON.parse(fs.readFileSync(EMOJI_CONFIG_PATH, 'utf8'));
            return {
                enabled: parsed.enabled !== false,
                items: Array.isArray(parsed.items)
                    ? parsed.items.map(normalizeItem).filter((i) => i.keyword && i.src)
                    : []
            };
        }
    } catch (e) {
        console.warn('[Emoji] Lỗi đọc emoji.json:', e.message);
    }
    return { enabled: true, items: [] };
}

function saveConfig(cfg) {
    const normalized = {
        enabled: cfg.enabled !== false,
        items: Array.isArray(cfg.items)
            ? cfg.items.map(normalizeItem).filter((i) => i.keyword && i.src)
            : []
    };
    fs.mkdirSync(path.dirname(EMOJI_CONFIG_PATH), { recursive: true });
    fs.writeFileSync(EMOJI_CONFIG_PATH, JSON.stringify(normalized, null, 2), 'utf8');
    return normalized;
}

function setEnabled(enabled) {
    const cfg = getConfig();
    cfg.enabled = Boolean(enabled);
    const saved = saveConfig(cfg);
    console.log(`😄 [Emoji] Trạng thái kích hoạt: ${saved.enabled ? 'BẬT' : 'TẮT'}.`);
    return saved;
}

function saveUploadedAsset({ filename = '', dataUrl = '' }) {
    const raw = String(dataUrl || '').trim();
    const match = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\r\n]+)$/);
    if (!match) {
        throw new Error('File tải lên phải là ảnh hoặc GIF hợp lệ (PNG, JPG, GIF, WebP, SVG).');
    }

    const mime = match[1].toLowerCase();
    const ext = ALLOWED_MIME_EXT[mime];
    if (!ext) {
        throw new Error(`Định dạng ${mime} không được hỗ trợ.`);
    }

    const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (buf.length === 0 || buf.length > MAX_ASSET_BYTES) {
        throw new Error('Dung lượng ảnh/GIF phải nhỏ hơn 8MB.');
    }

    fs.mkdirSync(EMOJI_ASSETS_DIR, { recursive: true });
    const baseName = path.basename(String(filename || 'icon'), path.extname(String(filename || '')))
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 32) || 'icon';
    const outName = `${baseName}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`;
    const outPath = path.join(EMOJI_ASSETS_DIR, outName);
    fs.writeFileSync(outPath, buf);

    return `/emoji/assets/${outName}`;
}

function addItem({ keyword, mediaType, src, effect, size, count }) {
    const cleanKw = String(keyword || '').trim();
    const cleanSrc = String(src || '').trim();
    if (!cleanKw) {
        throw new Error('Vui lòng nhập từ khóa trigger (VD: flower).');
    }
    if (!cleanSrc) {
        throw new Error('Vui lòng chọn ảnh/GIF hoặc nhập emoji để hiển thị.');
    }

    const cfg = getConfig();
    const lowerKw = cleanKw.toLowerCase();
    const dup = cfg.items.find((i) => i.keyword.toLowerCase() === lowerKw);
    if (dup) {
        throw new Error(`Từ khóa "${cleanKw}" đã tồn tại. Hãy xóa mục cũ hoặc chọn từ khóa khác.`);
    }

    const item = normalizeItem({
        keyword: cleanKw,
        mediaType,
        src: cleanSrc,
        effect,
        size,
        count
    });
    cfg.items.push(item);
    const saved = saveConfig(cfg);
    console.log(`😄 [Emoji] Đã thêm từ khóa "${item.keyword}" (hiệu ứng: ${item.effect}).`);
    return { item, config: saved };
}

function updateItem(id, updates = {}) {
    const cfg = getConfig();
    const idx = cfg.items.findIndex((i) => i.id === id);
    if (idx === -1) {
        throw new Error('Không tìm thấy Emoji cần sửa.');
    }

    const existing = cfg.items[idx];
    const cleanKw = updates.keyword !== undefined ? String(updates.keyword).trim() : existing.keyword;
    const cleanSrc = updates.src !== undefined ? String(updates.src).trim() : existing.src;
    if (!cleanKw) {
        throw new Error('Từ khóa trigger không được để trống.');
    }
    if (!cleanSrc) {
        throw new Error('Nguồn ảnh/Emoji không được để trống.');
    }

    const lowerKw = cleanKw.toLowerCase();
    const dup = cfg.items.find((i) => i.id !== id && i.keyword.toLowerCase() === lowerKw);
    if (dup) {
        throw new Error(`Từ khóa "${cleanKw}" đã tồn tại ở mục khác.`);
    }

    const updated = normalizeItem({
        ...existing,
        ...updates,
        id: existing.id,
        keyword: cleanKw,
        src: cleanSrc
    });
    cfg.items[idx] = updated;
    const saved = saveConfig(cfg);
    console.log(`✏️ [Emoji] Đã cập nhật "${updated.keyword}" (${updated.effect}, ${updated.size}px, ×${updated.count}).`);
    return { item: updated, config: saved };
}

function deleteItem(id) {
    const cfg = getConfig();
    const idx = cfg.items.findIndex((i) => i.id === id);
    if (idx === -1) {
        throw new Error('Không tìm thấy Emoji cần xóa.');
    }

    const [removed] = cfg.items.splice(idx, 1);
    const saved = saveConfig(cfg);

    // Dọn file đã upload trong public/emoji/assets nếu không còn item nào dùng chung
    if (removed.src && removed.src.startsWith('/emoji/assets/')) {
        const stillUsed = saved.items.some((i) => i.src === removed.src);
        if (!stillUsed) {
            const fileName = path.basename(removed.src);
            const fullPath = path.join(EMOJI_ASSETS_DIR, fileName);
            try {
                if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
            } catch (_) {}
        }
    }

    console.log(`🗑️ [Emoji] Đã xóa từ khóa "${removed.keyword}".`);
    return saved;
}

function triggerItem(item, io) {
    if (!item || !io) return false;
    io.emit('trigger_emoji', {
        id: item.id,
        keyword: item.keyword,
        mediaType: item.mediaType,
        src: item.src,
        effect: item.effect,
        size: item.size,
        count: item.count,
        ts: Date.now()
    });
    return true;
}

function testTrigger({ id, keyword }, io) {
    const cfg = getConfig();
    let item = null;
    if (id) {
        item = cfg.items.find((i) => i.id === id);
    } else if (keyword) {
        const lower = String(keyword).trim().toLowerCase();
        item = cfg.items.find((i) => i.keyword.toLowerCase() === lower);
    }
    if (!item) {
        throw new Error('Không tìm thấy Emoji để test.');
    }
    triggerItem(item, io);
    console.log(`🧪 [Emoji] Test hiệu ứng "${item.keyword}" (${item.effect}).`);
    return item;
}

// Khớp chính xác tin nhắn chat 1 từ khóa (không phân biệt hoa thường)
function handleChatMessage({ text = '', name = '' }, io) {
    const clean = String(text || '').trim().toLowerCase();
    if (!clean) return null;

    const cfg = getConfig();
    if (!cfg.enabled || cfg.items.length === 0) return null;

    const matched = cfg.items.find((i) => i.keyword.trim().toLowerCase() === clean);
    if (!matched) return null;

    triggerItem(matched, io);
    console.log(`😄 [Emoji] ${name || 'Viewer'} kích hoạt "${matched.keyword}" (${matched.effect}).`);
    return matched;
}

module.exports = {
    getConfig,
    saveConfig,
    setEnabled,
    saveUploadedAsset,
    addItem,
    updateItem,
    deleteItem,
    triggerItem,
    testTrigger,
    handleChatMessage
};
