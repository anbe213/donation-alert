const sqlite3 = require('sqlite3').verbose();
const path = require('path');

// Kết nối hoặc tạo mới file database
const dbPath = path.resolve(__dirname, 'apibank_donations.db');
const db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
        console.error('Lỗi khi kết nối database:', err.message);
    }
});

// Khởi tạo bảng
db.serialize(() => {
    // Bảng webhook_events để chống trùng lặp (Idempotency)
    db.run(`
        CREATE TABLE IF NOT EXISTS webhook_events (
            event_id TEXT PRIMARY KEY,
            processed_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    // Bảng donations lưu trữ giao dịch thành công
    db.run(`
        CREATE TABLE IF NOT EXISTS donations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id TEXT UNIQUE,
            bank_code TEXT,
            account_no TEXT,
            amount INTEGER,
            description TEXT,
            transaction_date TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    // Bảng điểm Demon của viewer theo YouTube channel_id
    db.run(`
        CREATE TABLE IF NOT EXISTS viewer_points (
            channel_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            avatar TEXT DEFAULT '',
            demon INTEGER NOT NULL DEFAULT 20,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    // Bảng kèo Predict
    db.run(`
        CREATE TABLE IF NOT EXISTS predictions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            option_a TEXT NOT NULL,
            option_b TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'open',
            winner TEXT DEFAULT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            resolved_at DATETIME DEFAULT NULL
        )
    `);

    // Bảng lịch sử farm trong từng kèo Predict
    db.run(`
        CREATE TABLE IF NOT EXISTS prediction_bets (
            prediction_id INTEGER NOT NULL,
            channel_id TEXT NOT NULL,
            name TEXT NOT NULL,
            side TEXT NOT NULL,
            amount INTEGER NOT NULL,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (prediction_id, channel_id)
        )
    `);
});

/**
 * Kiểm tra xem event_id đã được xử lý chưa
 * @param {string} eventId 
 * @returns {Promise<boolean>} true nếu đã tồn tại, false nếu chưa
 */
const hasEventBeenProcessed = (eventId) => {
    return new Promise((resolve, reject) => {
        db.get('SELECT event_id FROM webhook_events WHERE event_id = ?', [eventId], (err, row) => {
            if (err) return reject(err);
            resolve(!!row);
        });
    });
};

/**
 * Lưu event_id để đánh dấu là đã xử lý
 * @param {string} eventId 
 */
const markEventAsProcessed = (eventId) => {
    return new Promise((resolve, reject) => {
        db.run('INSERT INTO webhook_events (event_id) VALUES (?)', [eventId], function(err) {
            if (err) return reject(err);
            resolve(this.lastID);
        });
    });
};

/**
 * Thử đánh dấu event_id là đã xử lý một cách atomic (chống race condition)
 * @param {string} eventId
 * @returns {Promise<boolean>} true nếu đánh dấu mới thành công, false nếu event_id đã tồn tại
 */
const tryMarkEventAsProcessed = (eventId) => {
    return new Promise((resolve, reject) => {
        db.run('INSERT OR IGNORE INTO webhook_events (event_id) VALUES (?)', [eventId], function(err) {
            if (err) return reject(err);
            resolve(this.changes > 0);
        });
    });
};

/**
 * Lưu hoặc cập nhật thông tin giao dịch donate (an toàn khi gọi 2 pha: lưu thô -> cập nhật sau AI parsing)
 * @param {Object} data 
 */
const saveDonation = (data) => {
    return new Promise((resolve, reject) => {
        const { event_id, bank_code, account_no, amount, description, transaction_date } = data;
        db.run(
            `INSERT INTO donations (event_id, bank_code, account_no, amount, description, transaction_date)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(event_id) DO UPDATE SET
                bank_code = excluded.bank_code,
                account_no = excluded.account_no,
                amount = excluded.amount,
                description = excluded.description,
                transaction_date = excluded.transaction_date`,
            [event_id, bank_code, account_no, amount, description, transaction_date],
            function(err) {
                if (err) return reject(err);
                resolve(this.lastID);
            }
        );
    });
};

// ===== Demon Points & Predict Helpers =====

const getViewer = (channelId) => {
    return new Promise((resolve, reject) => {
        db.get(
            'SELECT channel_id, name, avatar, demon, updated_at FROM viewer_points WHERE channel_id = ?',
            [channelId],
            (err, row) => {
                if (err) return reject(err);
                resolve(row || null);
            }
        );
    });
};

const ensureViewer = (channelId, name, avatar = '', startingDemon = 20) => {
    return new Promise((resolve, reject) => {
        const safeName = String(name || channelId).trim() || 'Viewer';
        const safeAvatar = String(avatar || '').trim();
        db.run(
            `INSERT OR IGNORE INTO viewer_points (channel_id, name, avatar, demon)
             VALUES (?, ?, ?, ?)`,
            [channelId, safeName, safeAvatar, startingDemon],
            function(err) {
                if (err) return reject(err);
                const isNew = this.changes > 0;
                if (isNew) {
                    return resolve({
                        channel_id: channelId,
                        name: safeName,
                        avatar: safeAvatar,
                        demon: startingDemon,
                        isNew: true
                    });
                }
                db.run(
                    `UPDATE viewer_points
                     SET name = ?,
                         avatar = CASE WHEN ? <> '' THEN ? ELSE avatar END,
                         updated_at = CURRENT_TIMESTAMP
                     WHERE channel_id = ?`,
                    [safeName, safeAvatar, safeAvatar, channelId],
                    (uErr) => {
                        if (uErr) return reject(uErr);
                        getViewer(channelId)
                            .then((row) => resolve({ ...row, isNew: false }))
                            .catch(reject);
                    }
                );
            }
        );
    });
};

const addViewerDemon = (channelId, delta) => {
    return new Promise((resolve, reject) => {
        const amt = Math.trunc(Number(delta) || 0);
        db.run(
            `UPDATE viewer_points
             SET demon = MAX(0, demon + ?),
                 updated_at = CURRENT_TIMESTAMP
             WHERE channel_id = ?`,
            [amt, channelId],
            function(err) {
                if (err) return reject(err);
                getViewer(channelId).then(resolve).catch(reject);
            }
        );
    });
};

const setViewerDemon = (channelId, amount) => {
    return new Promise((resolve, reject) => {
        const amt = Math.max(0, Math.trunc(Number(amount) || 0));
        db.run(
            `UPDATE viewer_points
             SET demon = ?,
                 updated_at = CURRENT_TIMESTAMP
             WHERE channel_id = ?`,
            [amt, channelId],
            function(err) {
                if (err) return reject(err);
                getViewer(channelId).then(resolve).catch(reject);
            }
        );
    });
};

const deductViewerDemonAtomic = (channelId, amount) => {
    return new Promise((resolve, reject) => {
        const amt = Math.trunc(Number(amount) || 0);
        if (amt <= 0) return resolve(false);
        db.run(
            `UPDATE viewer_points
             SET demon = demon - ?,
                 updated_at = CURRENT_TIMESTAMP
             WHERE channel_id = ? AND demon >= ?`,
            [amt, channelId, amt],
            function(err) {
                if (err) return reject(err);
                resolve(this.changes > 0);
            }
        );
    });
};

const getTopViewers = (limit = 20) => {
    return new Promise((resolve, reject) => {
        db.all(
            `SELECT channel_id, name, avatar, demon, updated_at
             FROM viewer_points
             ORDER BY demon DESC, updated_at DESC
             LIMIT ?`,
            [Math.max(1, Math.min(100, Number(limit) || 20))],
            (err, rows) => {
                if (err) return reject(err);
                resolve(rows || []);
            }
        );
    });
};

const deleteViewersByNormalizedNames = (normalizedNames = []) => {
    if (!Array.isArray(normalizedNames) || normalizedNames.length === 0) {
        return Promise.resolve(0);
    }
    const placeholders = normalizedNames.map(() => '?').join(', ');
    return new Promise((resolve, reject) => {
        db.run(
            `DELETE FROM viewer_points
             WHERE LOWER(LTRIM(TRIM(name), '@')) IN (${placeholders})`,
            normalizedNames,
            function(err) {
                if (err) return reject(err);
                resolve(this.changes || 0);
            }
        );
    });
};

const createPredictionRow = ({ title, optionA, optionB }) => {
    return new Promise((resolve, reject) => {
        db.run(
            `INSERT INTO predictions (title, option_a, option_b, status)
             VALUES (?, ?, ?, 'open')`,
            [title, optionA, optionB],
            function(err) {
                if (err) return reject(err);
                resolve({
                    id: this.lastID,
                    title,
                    option_a: optionA,
                    option_b: optionB,
                    status: 'open',
                    winner: null
                });
            }
        );
    });
};

const updatePredictionStatus = (id, status, winner = null) => {
    return new Promise((resolve, reject) => {
        const isTerminal = status === 'resolved' || status === 'cancelled';
        const sql = isTerminal
            ? `UPDATE predictions SET status = ?, winner = ?, resolved_at = CURRENT_TIMESTAMP WHERE id = ? AND status IN ('open', 'locked')`
            : `UPDATE predictions SET status = ?, winner = ? WHERE id = ?`;
        db.run(sql, [status, winner, id], function(err) {
            if (err) return reject(err);
            resolve(this.changes > 0);
        });
    });
};

const getActivePredictionRow = () => {
    return new Promise((resolve, reject) => {
        db.get(
            `SELECT id, title, option_a, option_b, status, winner, created_at
             FROM predictions
             WHERE status IN ('open', 'locked')
             ORDER BY id DESC
             LIMIT 1`,
            [],
            (err, row) => {
                if (err) return reject(err);
                resolve(row || null);
            }
        );
    });
};

const getPredictionBets = (predictionId) => {
    return new Promise((resolve, reject) => {
        db.all(
            `SELECT prediction_id, channel_id, name, side, amount
             FROM prediction_bets
             WHERE prediction_id = ?`,
            [predictionId],
            (err, rows) => {
                if (err) return reject(err);
                resolve(rows || []);
            }
        );
    });
};

const getViewerBet = (predictionId, channelId) => {
    return new Promise((resolve, reject) => {
        db.get(
            `SELECT prediction_id, channel_id, name, side, amount
             FROM prediction_bets
             WHERE prediction_id = ? AND channel_id = ?`,
            [predictionId, channelId],
            (err, row) => {
                if (err) return reject(err);
                resolve(row || null);
            }
        );
    });
};

const upsertPredictionBet = (predictionId, channelId, name, side, addAmount) => {
    return new Promise((resolve, reject) => {
        const amt = Math.trunc(Number(addAmount) || 0);
        db.run(
            `INSERT INTO prediction_bets (prediction_id, channel_id, name, side, amount, updated_at)
             VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
             ON CONFLICT(prediction_id, channel_id) DO UPDATE SET
                name = excluded.name,
                amount = prediction_bets.amount + excluded.amount,
                updated_at = CURRENT_TIMESTAMP`,
            [predictionId, channelId, name, side, amt],
            function(err) {
                if (err) return reject(err);
                resolve(true);
            }
        );
    });
};

module.exports = {
    hasEventBeenProcessed,
    markEventAsProcessed,
    tryMarkEventAsProcessed,
    saveDonation,
    getViewer,
    ensureViewer,
    addViewerDemon,
    setViewerDemon,
    deductViewerDemonAtomic,
    getTopViewers,
    deleteViewersByNormalizedNames,
    createPredictionRow,
    updatePredictionStatus,
    getActivePredictionRow,
    getPredictionBets,
    getViewerBet,
    upsertPredictionBet
};
