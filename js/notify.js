// ==========================================================================
// 공통 알림 모듈 (탭 제목 깜빡임 + 알림음)
// index.html(채팅 채널)과 rand-chat.html(랜덤 채팅) 양쪽에서 공용으로 사용.
// 각 페이지의 <head>/<body> 스크립트 목록에서 main-logic.js / rand_chat-logic.js
// 보다 "먼저" 로드되어야 함 (이 파일이 정의하는 함수들을 그쪽에서 호출하기 때문).
// ==========================================================================

// 알림음 파일 경로. 사이트 구조상 페이지 기준으로 한 단계 위에 sound 폴더가 있어서
// 상대경로 "../sound/alert.mp3" 로 확인됨 (경로 확정: 실제 서버에서 테스트해서 검증한 값).
const ALERT_SOUND_PATH = '../sound/alert.mp3';

const ORIGINAL_PAGE_TITLE = document.title;
let titleBlinkInterval = null;
let alertAudio = null;
let audioUnlocked = false;

// 브라우저 자동재생 정책 때문에, 페이지 로드 후 사용자가 한 번이라도
// 클릭/키입력 등 상호작용을 하기 전에는 Audio.play()가 소리 없이 차단됨.
// 그래서 문서 전체에 "최초 1회" 상호작용 리스너를 걸어두고, 그 순간에
// 오디오 엘리먼트를 미리 만들어 재생을 한 번 트라이해서 잠금을 풀어놓음.
function unlockAlertAudioOnce() {
    if (audioUnlocked) return;
    audioUnlocked = true;
    if (!alertAudio) alertAudio = new Audio(ALERT_SOUND_PATH);
    const prevVolume = alertAudio.volume;
    alertAudio.volume = 0;
    alertAudio.play()
        .then(() => {
            alertAudio.pause();
            alertAudio.currentTime = 0;
            alertAudio.volume = prevVolume;
        })
        .catch((err) => {
            alertAudio.volume = prevVolume;
            console.warn(`[알림음] 초기 잠금 해제 실패 (경로 확인: ${new URL(ALERT_SOUND_PATH, location.href).href}):`, err);
        });
}
['click', 'keydown', 'touchstart'].forEach(evt => {
    document.addEventListener(evt, unlockAlertAudioOnce, { once: true });
});

// 새 메시지 / 매칭 성사 등 알림이 필요한 순간에 호출하는 공용 사운드 재생 함수
function playAlertSound() {
    try {
        if (!alertAudio) alertAudio = new Audio(ALERT_SOUND_PATH);
        alertAudio.currentTime = 0;
        alertAudio.play().catch((err) => {
            console.warn(`[알림음] 재생 실패 (경로 확인: ${new URL(ALERT_SOUND_PATH, location.href).href}):`, err);
        });
    } catch (e) {
        console.warn('[알림음] 재생 중 오류:', e);
    }
}

function startTitleBlink() {
    if (titleBlinkInterval) return; // 이미 깜빡이는 중이면 중복 시작 방지
    let toggle = false;
    titleBlinkInterval = setInterval(() => {
        document.title = toggle ? '💬 새 메시지 도착!' : ORIGINAL_PAGE_TITLE;
        toggle = !toggle;
    }, 1000);
}

function stopTitleBlink() {
    if (!titleBlinkInterval) return;
    clearInterval(titleBlinkInterval);
    titleBlinkInterval = null;
    document.title = ORIGINAL_PAGE_TITLE;
}

// 탭이 다시 보이는 순간, 깜빡이고 있었다면 즉시 원래 제목으로 복구
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') stopTitleBlink();
});

// 백그라운드 탭일 때만 제목을 깜빡이고, 소리는 항상 울리는 공용 헬퍼
function fireAlert() {
    playAlertSound();
    if (document.visibilityState !== 'visible') {
        startTitleBlink();
    }
}
