const socket = io();

const titleEl = document.getElementById('cd-title');
const middleEl = document.getElementById('cd-middle');
const endEl = document.getElementById('cd-end');
const fillEl = document.getElementById('countdown-bar-fill');

let countdownData = null;

socket.on('connect', () => {
    socket.emit('request_countdown_init');
});

socket.on('update_countdown', (data) => {
    countdownData = data;
    updateUI();
});

function parseTime(str) {
    const parts = (str || "00:00:00").split(':').map(Number);
    let hours = parts[0] || 0;
    let minutes = parts[1] || 0;
    let seconds = parts[2] || 0;
    return hours * 3600 + minutes * 60 + seconds;
}

function formatTime(totalSeconds) {
    let h = Math.floor(totalSeconds / 3600);
    let m = Math.floor((totalSeconds % 3600) / 60);
    let s = Math.floor(totalSeconds % 60);
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

function updateUI() {
    if (!countdownData) return;

    titleEl.innerText = countdownData.title || '';
    endEl.innerText = countdownData.limit && countdownData.limit.trim() !== ''
        ? countdownData.limit
        : '00:00:00';

    const baseRemainingSec = parseTime(countdownData.end);
    const realStartTime = countdownData.real_start_time
        ? new Date(countdownData.real_start_time).getTime()
        : Date.now();
    const now = Date.now();

    let elapsedRealSeconds = Math.floor((now - realStartTime) / 1000);
    if (elapsedRealSeconds < 0) elapsedRealSeconds = 0;

    const remainingSeconds = Math.max(0, baseRemainingSec - elapsedRealSeconds);

    const limitSec = countdownData.limit && countdownData.limit.trim() !== ''
        ? parseTime(countdownData.limit)
        : 0;
    const referenceSec = limitSec > 0
        ? Math.max(limitSec, remainingSeconds)
        : Math.max(baseRemainingSec, 1);

    let percentage = referenceSec > 0 ? (remainingSeconds / referenceSec) * 100 : 0;
    if (percentage < 0) percentage = 0;
    if (percentage > 100) percentage = 100;

    if (remainingSeconds <= 0) {
        middleEl.innerText = '00:00:00 (HẾT GIỜ!)';
        fillEl.style.width = '0%';
    } else {
        middleEl.innerText = formatTime(remainingSeconds);
        fillEl.style.width = `${percentage}%`;
    }

    // --- Xử lý Nhân vật cưỡi trên thanh (Enemy) ---
    const charEl = document.getElementById('cd-character');
    charEl.style.display = 'block';

    if (countdownData.enemySize) {
        const baseHeight = 60;
        charEl.style.height = `${baseHeight * parseFloat(countdownData.enemySize)}px`;
    }

    charEl.style.left = `${percentage}%`;

    // Chọn ảnh Enemy theo 4 giai đoạn (đảo ngược: 100% -> 0% đi qua enemy1 -> enemy2 -> enemy3 -> enemy4)
    let enemyIndex = 4;
    if (percentage < 25) {
        enemyIndex = 4;
    } else if (percentage < 50) {
        enemyIndex = 3;
    } else if (percentage < 75) {
        enemyIndex = 2;
    } else {
        enemyIndex = 1;
    }

    const expectedSrc = `assets/enemy${enemyIndex}.webp`;
    if (!charEl.src.includes(`enemy${enemyIndex}.webp`) && !charEl.src.includes(`enemy${enemyIndex}.gif`)) {
        charEl.src = expectedSrc;
    }
}

// Cập nhật mỗi giây
setInterval(updateUI, 1000);
