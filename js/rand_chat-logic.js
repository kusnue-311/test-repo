// ==========================================================================
// 랜덤 채팅 - 실제 큐 기반 매칭 로직
//
// 매칭 자체(누구와 연결할지, 중복 매칭 방지)는 전부 서버(RPC join_random_queue,
// random-chat-schema.sql)에서 SELECT ... FOR UPDATE SKIP LOCKED 로 원자적으로
// 처리됨. 이 파일은 그 결과를 화면에 반영하는 역할만 함.
// ==========================================================================

let currentRandomRoomId = null;
let isSearching = false; // 매칭 버튼 연타/중복 요청 방지용 클라이언트 측 가드
const renderedMessageIds = new Set();
let lastRandomSenderId = null; 

// 랜덤채팅 전용 알림 헬퍼: notify.js의 fireAlert()는 원래 "소리는 항상, 제목 깜빡임은
// 백그라운드일 때만" 울리는 공용 함수라 포그라운드에서도 매번 소리가 남.
// 랜덤채팅에서는 탭이 백그라운드일 때만(=안 보고 있을 때만) 알림이 울리도록 여기서 한 번 감싸줌.
function fireRandomChatAlert() {
    if (document.visibilityState !== 'visible') {
        fireAlert();
    }
}

// 엔터키 제어
function handleRandomKey(event) {
    if (event.key === 'Enter') {
        sendRandomMessage();
    }
}

// 랜덤 매칭 시작
async function startRandomMatch() {
    if (isSearching || currentRandomRoomId) return; // 이미 검색 중이거나 채팅 중이면 무시

    const { data: { session } } = await supabaseClient.auth.getSession();
    if (!session) {
        alert("랜덤 채팅을 이용하시려면 로그인이 필요합니다!");
        window.location.href = '/login.html';
        return;
    }

    isSearching = true;
    document.getElementById('state-start').classList.add('hidden');
    document.getElementById('state-loading').classList.remove('hidden');
    document.getElementById('state-chat').classList.add('hidden');

    // 내가 대기하는 동안, 다른 사람이 나를 매칭시켜주는 순간(큐 UPDATE)을 실시간으로 구독
    subscribeToRandomQueue((roomId) => {
        if (!isSearching) return; // 이미 취소했는데 뒤늦게 도착한 이벤트면 무시
        unsubscribeFromRandomQueue();
        enterMatchedRoom(roomId);
    });

    const result = await joinRandomQueue();

    if (!result.ok) {
        isSearching = false;
        unsubscribeFromRandomQueue();
        document.getElementById('state-loading').classList.add('hidden');
        document.getElementById('state-start').classList.remove('hidden');
        if (result.reason === 'not_logged_in') {
            alert("랜덤 채팅을 이용하시려면 로그인이 필요합니다!");
            window.location.href = '/login.html';
        } else {
            alert('매칭 요청 중 문제가 발생했습니다. 잠시 후 다시 시도해주세요.');
        }
        return;
    }

    // 큐에 참가하는 그 즉시 대기 중이던 상대와 바로 매칭된 경우
    if (result.matched) {
        unsubscribeFromRandomQueue();
        enterMatchedRoom(result.roomId, result.partnerName);
    }
    // 매칭 안 됐으면 위에서 건 구독이 상대가 나타날 때까지 대기 상태로 남아있음
}

// 랜덤 매칭 취소 (대기 중일 때만)
async function stopRandomMatch() {
    isSearching = false;
    await leaveRandomQueue();      // 서버 취소를 먼저 확정
    unsubscribeFromRandomQueue();  // 그 다음 구독 해제

    document.getElementById('state-loading').classList.add('hidden');
    document.getElementById('state-start').classList.remove('hidden');
}

// 매칭 완료 상태로 진입 (즉시 매칭이든, 대기하다 매칭이든 공통 진입점)
async function enterMatchedRoom(roomId, partnerName) {
    isSearching = false;
    currentRandomRoomId = roomId;
    renderedMessageIds.clear(); // 새 매칭방 진입 시 이전 방의 id 흔적 초기화
    lastRandomSenderId = null; // 이전 방의 발신자 연속 표시 흔적도 초기화

    document.getElementById('state-loading').classList.add('hidden');
    document.getElementById('state-start').classList.add('hidden');
    document.getElementById('state-chat').classList.remove('hidden');

    // 매칭이 성사된 순간 알림 (백그라운드 탭일 때만 소리+깜빡임)
    fireRandomChatAlert();

    const statusText = document.getElementById('chat-status-text');
    if (statusText) statusText.innerText = '🟢 익명의 유저와 연결되었습니다.';

    const msgContainer = document.getElementById('random-messages');
    msgContainer.innerHTML = '<div class="system-notice">대화방이 생성되었습니다. 욕설이나 비방은 자제해 주세요.</div>';

    // 기존 대화 이력 로드 (재접속 등 대비. 새 매칭 직후엔 보통 비어있음)
    const history = await fetchRandomRoomMessages(roomId);
    (history || []).forEach(m => appendMessageBubble(m));
    msgContainer.scrollTop = msgContainer.scrollHeight;

    // 새 메시지 실시간 구독
    subscribeToRandomRoomMessages(roomId, (msg) => {
        appendMessageBubble(msg);
        msgContainer.scrollTop = msgContainer.scrollHeight;

        // 상대방이 보낸 메시지일 때만, 그리고 백그라운드 탭일 때만 알림 (내가 방금 보낸 메시지는 제외)
        if (msg.sender_id && msg.sender_id !== getCachedSenderId()) {
            fireRandomChatAlert();
        }
    });

    // 상대방이 연결을 끊는 순간 감지
    subscribeToRandomRoomStatus(roomId, () => {
        if (currentRandomRoomId !== roomId) return;
        const msgContainer2 = document.getElementById('random-messages');
        const notice = document.createElement('div');
        notice.className = 'system-notice';
        notice.innerText = '상대방이 대화방을 나갔습니다.';
        msgContainer2.appendChild(notice);
        msgContainer2.scrollTop = msgContainer2.scrollHeight;
        lastRandomSenderId = null; // 시스템 알림 다음에는 이름을 다시 보여주도록 리셋

        const statusText2 = document.getElementById('chat-status-text');
        if (statusText2) statusText2.innerText = '🔴 상대방이 연결을 끊었습니다.';
    });
}

// 메시지 말풍선 렌더링 (내 메시지인지 sender_id로 판별)
function appendMessageBubble(m) {
    if (m.id != null) {
        if (renderedMessageIds.has(m.id)) return; // 이미 그려진 메시지면 중복 방지
        renderedMessageIds.add(m.id);
    }

    const msgContainer = document.getElementById('random-messages');
    const myId = getCachedSenderId();
    const isMe = m.sender_id === myId;
    // 채팅 채널(main-logic.js)과 동일하게, 직전 메시지와 발신자가 같으면 이름을 생략함
    const isSameSenderAsBefore = m.sender_id === lastRandomSenderId;

    const bubble = document.createElement('div');
    bubble.className = isMe ? 'chat-bubble-me' : 'chat-bubble-other';
    if (m.id != null) bubble.dataset.msgId = m.id; // 전송 실패 시 이 말풍선을 찾아 제거하기 위한 식별자

    if (isSameSenderAsBefore) {
        bubble.classList.add('consecutive');
    }

    if (!isMe && !isSameSenderAsBefore) {
        const nameEl = document.createElement('div');
        nameEl.className = 'chat-sender-name';
        nameEl.innerText = '익명의 유저';
        bubble.appendChild(nameEl);
    }

    const span = document.createElement('span');
    if (m.message_type === 'image') {
        const img = document.createElement('img');
        img.className = 'chat-image-content';
        img.src = m.message;
        img.alt = '전송된 이미지';
        img.loading = 'lazy';
        // 이미지는 로딩 전엔 높이가 거의 0이라, 로드 완료 후 다시 한번 맨 아래로 스크롤
        img.onload = () => { msgContainer.scrollTop = msgContainer.scrollHeight; };
        bubble.appendChild(img);
    } else {
        span.innerText = m.message;
        bubble.appendChild(span);
    }

    msgContainer.appendChild(bubble);
    lastRandomSenderId = m.sender_id;
}

// 전송 실패 시 임시로 그려뒀던 말풍선 제거
function removeMessageBubble(id) {
    const msgContainer = document.getElementById('random-messages');
    const el = msgContainer.querySelector(`[data-msg-id="${id}"]`);
    if (el) el.remove();
    renderedMessageIds.delete(id);
}

// 내가 메시지 보내기 (DB insert만 하고, 화면 반영은 realtime 구독 콜백이 처리)
async function sendRandomMessage() {
    const input = document.getElementById('random-input');
    const text = input.value.trim();
    if (!text || !currentRandomRoomId) return;

    input.value = '';

    const roomId = currentRandomRoomId;
    const myId = getCachedSenderId();
    const tempId = `temp-${Date.now()}-${Math.random()}`;

    // 서버 응답을 기다리지 않고 임시 id로 즉시 화면에 표시
    appendMessageBubble({ id: tempId, sender_id: myId, message: text });

    const result = await sendRandomMessageRemote(roomId, text);

    if (!result.ok) {
        // 실패했으면 방금 그린 임시 말풍선을 지우고 에러 안내
        removeMessageBubble(tempId);
        if (result.reason === 'room_gone') {
            alert('상대가 채팅방에 존재하지 않습니다.');
        } else {
            alert('메시지 전송에 실패했습니다. 잠시 후 다시 시도해주세요.');
        }
        return;
    }

    // 성공하면 임시 id를 실제 DB id로 교체 등록
    // (이래야 realtime으로 같은 메시지가 다시 도착해도 appendMessageBubble이 중복 렌더링을 막음)
    renderedMessageIds.delete(tempId);
    if (result.data && result.data.id != null) {
        renderedMessageIds.add(result.data.id);
    }
}

// [추가] 랜덤 채팅 사진 버튼 - 파일 선택 즉시 Supabase Storage 업로드 후 이미지 메시지로 전송
async function handleRandomImageSelect(event) {
    const file = event.target.files[0];
    event.target.value = ""; // 같은 파일을 다시 선택해도 onchange가 또 발동하도록 초기화

    if (!file || !currentRandomRoomId) return;

    const roomId = currentRandomRoomId;

    try {
        const result = await sendRandomImageMessage(roomId, file);

        if (!result.ok) {
            if (result.reason === 'room_gone') {
                alert('상대가 채팅방에 존재하지 않습니다.');
            } else {
                alert('이미지 전송에 실패했습니다. 잠시 후 다시 시도해주세요.');
            }
            return;
        }

        // 내 메시지는 realtime 왕복을 기다리지 않고 즉시 화면에 반영
        // (appendMessageBubble이 id 기준으로 중복을 걸러주므로, 나중에 realtime으로
        //  같은 메시지가 다시 도착해도 두 번 그려지지 않음)
        if (currentRandomRoomId === roomId) {
            appendMessageBubble(result.data);
            const msgContainer = document.getElementById('random-messages');
            msgContainer.scrollTop = msgContainer.scrollHeight;
        }
    } catch (err) {
        console.error('이미지 업로드 오류:', err);
        alert(err.message || '이미지 업로드 중 문제가 발생했습니다. 잠시 후 다시 시도해주세요.');
    }
}

// 연결 끊기
async function exitRandomChat() {
    if (!currentRandomRoomId) return;

    if (!confirm("정말 이 대화방을 나가시겠습니까?")) return;

    stopTitleBlink(); // 방을 나가면 깜빡이던 제목도 원래대로 정리
    const roomId = currentRandomRoomId;
    currentRandomRoomId = null;

    unsubscribeFromRandomRoomMessages();
    unsubscribeFromRandomRoomStatus();
    await leaveRandomRoom(roomId);

    document.getElementById('state-chat').classList.add('hidden');
    document.getElementById('state-start').classList.remove('hidden');
}

// 탭 닫기/새로고침 시에도 대기열/매칭방에서 확실히 빠지도록 처리
// (안 하면 큐에 유령처럼 남아서 다른 사람과 "먼저 매칭됐지만 사라진" 상대로 매칭되는 버그가 생김)
window.addEventListener('pagehide', () => {
    if (isSearching) {
        leaveRandomQueueBeacon();
    }
    if (currentRandomRoomId) {
        leaveRandomRoomBeacon(currentRandomRoomId);
    }
});
