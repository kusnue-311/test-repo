// 클라이언트 상태 저장소
// - channels: supabase의 chat_rooms 테이블에서 받아온 방 목록 캐시
// - channelMessages: 각 방의 메시지 캐시. 실제 메시지는 supabase chat_messages
//   테이블에 저장되고, realtime 구독을 통해 이 캐시에 채워짐
const webStorage = {
    selectedRoomId: null,
    pendingRoomId: null, // 비밀번호 확인을 기다리는 중인 방 id
    channels: [],
    channelMessages: {}
};

// 방에 들어가 있는 동안 주기적으로 "나 아직 있어요" 신호를 보내는 타이머
// (새로고침/강제종료 등 비정상 퇴장 시 서버가 자동으로 인원수를 정리할 수 있게 함)
let heartbeatInterval = null;

// ── 새 메시지 알림 ────────────────────────────────────────────────
// 실제 알림음 재생 / 탭 제목 깜빡임 로직은 js/notify.js (공용 모듈, index.html과
// rand-chat.html에서 공유)에 있음. 여기서는 "방 채팅 메시지"에 맞는 필터링만 함.
// 시스템 알림(입장/퇴장/강퇴/청소)이나 나에게만 보이는 비공개 명령어 결과는 제외.
function notifyNewRoomMessage(m) {
    try {
        if (!m) { console.debug('[알림] 메시지 없음, 스킵'); return; }

        if (m.message_type === 'system') {
            // 시스템 메시지 중 "OOO님이 입장했습니다" 류의 입장 알림만 예외적으로 통과시킴
            // (강퇴/청소/퇴장 등 나머지 시스템 메시지는 계속 알림 없이 조용히 표시만 됨)
            const isEntryNotice = typeof m.message === 'string' && m.message.includes('입장');
            if (!isEntryNotice) { console.debug('[알림] 시스템 메시지(입장 아님), 스킵'); return; }
        } else if (m.message_type === 'command' && !m.sender_id) {
            console.debug('[알림] 비공개 명령어 결과, 스킵'); return;
        }

        // 입장 알림이든 일반 메시지든, 그 주체가 나 자신이면 알림을 울리지 않음
        if (m.sender_id && m.sender_id === getCachedSenderId()) { console.debug('[알림] 나 자신에 대한 알림, 스킵'); return; }

        console.debug('[알림] 새 메시지 알림 실행, visibilityState =', document.visibilityState);
        fireAlert(); // notify.js 공용 함수: 소리 재생 + (백그라운드 탭이면) 제목 깜빡임
    } catch (e) {
        console.warn('[알림] notifyNewRoomMessage 중 오류:', e);
    }
}

window.onload = function() {
    if (document.getElementById('room-list-container')) {
        loadChannelList();
    }
};

// 탭을 닫거나 새로고침, 다른 사이트로 이동할 때 발생.
// beforeunload 대신 pagehide + keepalive fetch를 사용해야
// 페이지가 사라지는 도중에도 요청이 끝까지 전송될 확률이 높음.
window.addEventListener('pagehide', () => {
    if (webStorage.selectedRoomId) {
        clearRoomPresenceBeacon(webStorage.selectedRoomId);
        leaveChatRoomBeacon(webStorage.selectedRoomId);
    }
});

// 브라우저가 백그라운드 탭의 setInterval을 느리게 돌리기 때문에(1분 이상으로 스로틀링),
// 방에 들어가 있는 상태로 탭을 오래 안 보고 있으면 last_seen_at 갱신이 밀려서
// 다른 사람 화면(및 내 화면)의 참여자 리스트에서 내가 빠져 보이는 문제가 생김.
// 탭이 다시 포그라운드로 돌아오는 순간 즉시 프레즌스를 갱신하고 리스트를 새로고침해서
// 밀린 걸 바로 따라잡음.
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;

    stopTitleBlink(); // 탭으로 돌아왔으니 깜빡이던 제목을 원래대로 되돌림

    const roomId = webStorage.selectedRoomId;
    if (!roomId) return;

    recordRoomPresence(roomId);
    refreshRoomParticipants(roomId);
});

// 로그아웃(또는 세션 만료 등으로 session이 사라지는 모든 경우) 시,
// 채팅방에 들어가 있는 상태였다면 화면/서버 프레즌스를 정리하고 강제로 퇴장시킴.
// supabase-client.js의 onAuthStateChange가 로그인 상태 바뀔 때마다 이 이벤트를 쏴줌.
window.addEventListener('undergarden:auth-changed', (e) => {
    const session = e.detail ? e.detail.session : null;
    if (!session && webStorage.selectedRoomId) {
        exitChatRoom();
    }
});

/* ==========================================================================
   채팅 채널 목록 (supabase 조회)
   ========================================================================== */
async function loadChannelList() {
    const rooms = await fetchChatRooms(); // supabase-client.js 에서 실제 DB 조회
    webStorage.channels = rooms || [];
    renderChannelGrid();
}

// 새로고침 버튼 클릭 시: 페이지 전체가 아니라 방 목록 데이터만 다시 불러옴
async function refreshRoomList() {
    const btn = document.getElementById('room-list-refresh-btn');
    if (btn) {
        if (btn.disabled) return; // 이미 새로고침 중이면 중복 클릭 무시
        btn.disabled = true;
        btn.classList.add('is-refreshing');
    }

    try {
        await loadChannelList();
    } finally {
        if (btn) {
            // 너무 빨리 끝나면 회전이 눈에 안 보일 수 있어서 최소 시간만큼은 돌려줌
            setTimeout(() => {
                btn.classList.remove('is-refreshing');
                btn.disabled = false;
            }, 350);
        }
    }
}

// [보안 수정] 이전에는 innerHTML로 ch.title / ch.region / ch.host_name(전부 유저 입력값)을
// 그대로 꽂아서 Stored XSS가 가능했음 (로그인 없이도 보이는 방 목록 화면이라 파급력 큼).
// 방 제목의 <img onerror=...> 같은 태그가 그대로 파싱되지 않도록, 이제는 innerHTML을 쓰지 않고
// DOM API(createElement + textContent)로만 값을 채워서 어떤 값이 와도 항상 순수 텍스트로만 표시되게 함.
function renderChannelGrid() {
    const grid = document.getElementById('room-list-container');
    if (!grid) return;
    grid.innerHTML = "";

    webStorage.channels.forEach(ch => {
        const tr = document.createElement('tr');
        tr.className = "room-list-row";

        const genderLabel = ch.host_gender === 'male' ? '남성' : ch.host_gender === 'female' ? '여성' : '무관';

        // 지역
        const tdRegion = document.createElement('td');
        tdRegion.className = 'room-region';
        tdRegion.textContent = ch.region || '전체';

        // 방 제목 (+ 비밀번호 잠금 아이콘)
        const tdTitle = document.createElement('td');
        tdTitle.className = 'room-title';
        if (ch.has_password) {
            const lockIcon = document.createElement('span');
            lockIcon.className = 'room-lock-icon';
            lockIcon.textContent = '🔒';
            tdTitle.appendChild(lockIcon);
        }
        tdTitle.appendChild(document.createTextNode(ch.title || '제목 없음'));

        // 인원수
        const tdCount = document.createElement('td');
        tdCount.className = 'room-count';
        tdCount.textContent = `${ch.current_count || 1} / ${ch.max_count || 8}명`;

        // 방장
        const tdHost = document.createElement('td');
        tdHost.className = 'room-host';
        tdHost.textContent = ch.host_name || '운영자';

        // 나이 제한
        const tdAge = document.createElement('td');
        tdAge.className = 'room-age';
        tdAge.textContent = ch.age_limit || '무관';

        // 성별 제한
        const tdGender = document.createElement('td');
        tdGender.className = 'room-gender';
        tdGender.textContent = genderLabel;

        tr.append(tdRegion, tdTitle, tdCount, tdHost, tdAge, tdGender);

        tr.onclick = () => {
            enterChatRoom(ch.id);
        };

        grid.appendChild(tr);
    });
}

/* ==========================================================================
   방 만들기 폼 제어
   ========================================================================== */
function showRoomCreateForm() {
    document.getElementById('room-list-wrapper').classList.add('hidden');
    document.getElementById('room-create-form').classList.remove('hidden');

    // 폼 초기화
    document.getElementById('new-room-title').value = '';
    document.getElementById('new-room-maxcount').value = 8;
    document.getElementById('new-room-pw-toggle').checked = false;
    document.getElementById('new-room-password').value = '';
    document.getElementById('new-room-password').classList.add('hidden');
}

function cancelRoomCreate() {
    document.getElementById('room-create-form').classList.add('hidden');
    document.getElementById('room-list-wrapper').classList.remove('hidden');
}

function togglePasswordField() {
    const usePassword = document.getElementById('new-room-pw-toggle').checked;
    const pwInput = document.getElementById('new-room-password');

    if (usePassword) {
        pwInput.classList.remove('hidden');
        pwInput.focus();
    } else {
        pwInput.classList.add('hidden');
        pwInput.value = '';
    }
}

async function submitRoomCreate() {
    if (!isLoggedIn()) {
        alert('로그인 후 이용해주세요.');
        window.location.href = '/login.html';
        return;
    }

    const title = document.getElementById('new-room-title').value.trim();
    
    // 1. 입력된 숫자를 가져옵니다.
    const maxCountRaw = parseInt(document.getElementById('new-room-maxcount').value, 10);
    
    // 2. 숫자가 아니거나, 1보다 작거나, 50보다 크면 차단하는 로직을 추가합니다.
    if (isNaN(maxCountRaw) || maxCountRaw < 1 || maxCountRaw > 50) {
        alert('최대 인원수는 1명에서 50명 사이로 입력해주세요.');
        document.getElementById('new-room-maxcount').focus();
        return;
    }
    
    // 검증을 통과한 값을 maxCount 변수에 할당합니다.
    const maxCount = maxCountRaw;
    
    const usePassword = document.getElementById('new-room-pw-toggle').checked;
    const password = document.getElementById('new-room-password').value;

    if (!title) {
        alert('방 제목을 입력해주세요.');
        return;
    }
    if (usePassword && !password) {
        alert('비밀번호를 입력해주세요.');
        return;
    }

    // 실제로 방을 만들기 전에 먼저 금지어/위반 횟수부터 확인
    // (여기서 위반이 기록되어야 5회/8회 카운트가 정상적으로 쌓임)
    const violation = await checkFilterViolation('room_title', title);
    if (violation.blocked) {
        alert(violation.message || '방 제목에 사용할 수 없는 단어가 포함되어 있습니다.');
        return;
    }

    const createBtn = document.querySelector('#room-create-form .create-room-btn');
    if (createBtn) createBtn.disabled = true;

    // 실제 비밀번호 해싱 및 저장은 supabase 쪽 RPC(create_chat_room)에서 처리
    const result = await createRoomRemote(title, maxCount, usePassword ? password : null);

    if (createBtn) createBtn.disabled = false;

    if (result.error) {
        // DB(RPC)가 던진 실제 사유(예: "최대 인원수는 2명에서 50명 사이여야 합니다.")를 그대로 노출
        alert(result.error);
        return;
    }

    const newRoom = result.data;
    if (!newRoom) {
        alert('방 개설 중 문제가 발생했습니다. 잠시 후 다시 시도해주세요.');
        return;
    }

    cancelRoomCreate();

    await loadChannelList();
    enterChatRoom(newRoom.id);
}

/* ==========================================================================
   채팅방 입장 / 퇴장
   ========================================================================== */
async function enterChatRoom(id) {
    if (!isLoggedIn()) {
        alert('로그인 후 이용해주세요.');
        window.location.href = '/login.html';
        return;
    }

    // [추가] RPC까지 안 가고 여기서 먼저 막음 (빠른 UX). 최종 방어는 join_chat_room RPC의 PROFILE_INCOMPLETE 체크.
    const myProfile = await fetchMyProfile();
    const isProfileComplete = !!(
        myProfile &&
        myProfile.nickname && myProfile.nickname.trim() &&
        myProfile.age &&
        myProfile.gender && myProfile.gender.trim() &&
        myProfile.region && myProfile.region.trim()
    );
    if (!isProfileComplete) {
        alert('프로필 설정을 해주세요!');
        return;
    }

    const chInfo = webStorage.channels.find(c => c.id === id);
    if (!chInfo) {
        alert('존재하지 않는 방입니다.');
        loadChannelList();
        return;
    }

    if (chInfo.has_password) {
        // 비밀번호가 걸린 방은 모달을 먼저 띄우고, 검증은 supabase RPC에서 처리
        webStorage.pendingRoomId = id;
        openPasswordModal();
        return;
    }

    openRoomDirectly(id);
}

async function openRoomDirectly(id) {
    const chInfo = webStorage.channels.find(c => c.id === id);
    if (!chInfo) return;

    // 이 방에서 강퇴당했거나, 방장에게 차단당한 상태면 입장 자체를 막음
    // (완전한 서버 강제는 아니고 클라이언트 단 체크 - chat-commands-schema.sql 상단 주석 참고)
    if (await checkRoomKick(id)) {
        alert('이 방에서 강퇴당해 다시 입장할 수 없습니다.');
        await loadChannelList();
        return;
    }
    if (await checkRoomBlock(id)) {
        alert('방장에게 차단되어 이 방에 입장할 수 없습니다.');
        await loadChannelList();
        return;
    }

    // 실제 정원 체크와 인원수 +1은 서버(RPC)에서 처리됨. 방이 꽉 찼으면 여기서 막힘.
    const joinResult = await joinChatRoom(id);
    if (!joinResult.ok) {
        if (joinResult.reason === 'room_full') {
            alert('인원이 가득 찬 방입니다.');
        } else if (joinResult.reason === 'duplicate_nickname') {
            alert('이미 같은 닉네임으로 이 방에 접속 중인 사용자가 있습니다.');
        } else if (joinResult.reason === 'profile_incomplete') {
            alert('프로필 설정을 해주세요!');
        } else if (joinResult.reason === 'not_logged_in') {
            alert('로그인 후 이용해주세요.');
            window.location.href = '/login.html';
        } else if (joinResult.reason === 'room_gone') {
            // 새로고침을 안 해서 목록엔 남아있지만 실제로는 이미 사라진 방
            alert('존재하지 않는 방입니다.');
        } else {
            alert('입장 중 문제가 발생했습니다. 잠시 후 다시 시도해주세요.');
        }
        await loadChannelList(); // 최신 목록/인원수 반영 (사라진 방은 목록에서 제거됨)
        return;
    }

    webStorage.selectedRoomId = id;

    const overlay = document.getElementById('room-chat-box');
    overlay.classList.remove('hidden');
    setHeaderToRoomMode(chInfo.title);

    // 방에 들어와 있는 동안은 확성기를 완전히 숨기고, 방 인원 리스트만 보여줌
    document.querySelector('.megaphone-panel')?.classList.add('hidden');
    document.getElementById('room-participant-panel')?.classList.remove('hidden');

    // recordRoomPresence + refreshRoomParticipants가 순차 네트워크 왕복이라
    // 완료될 때까지 몇백ms 정도 리스트가 비어 보이는 딜레이가 있었음.
    // 실제 데이터가 오기 전까지 내 닉네임을 먼저 낙관적으로 띄워서 체감 딜레이를 없앰
    // (호스트 여부 등 정확한 정보는 뒤이은 refreshRoomParticipants가 곧바로 덮어씀)
    const participantListEl = document.getElementById('room-participant-list');
    const participantCountEl = document.getElementById('room-participant-count');
    const participantMaxEl = document.getElementById('room-participant-max');
    // [추가] 방 목록 조회 시 이미 받아온 max_count를 방 인원 패널의 "( n / 정원 )"에 표시
    if (participantMaxEl) participantMaxEl.innerText = chInfo.max_count || '-';
    if (participantListEl && cachedSenderName) {
        participantListEl.innerHTML = "";
        const item = document.createElement('div');
        item.className = 'room-participant-item';
        item.innerText = cachedSenderName;
        participantListEl.appendChild(item);
        if (participantCountEl) participantCountEl.innerText = '1';
    }

    // 방 참가자 프레즌스 기록 (/강퇴, /방랭킹 이 "지금 이 방에 누가 있는지" 알 수 있게)
    await recordRoomPresence(id);
    await refreshRoomParticipants(id);

    // 채팅창을 열면서 기존 대화 이력을 supabase에서 불러옴
    document.getElementById('room-messages').innerHTML = "";
    const history = await fetchRoomMessages(id);
    webStorage.channelMessages[id] = [];
    (history || []).forEach(m => {
        const processed = processIncomingRoomMessage(id, m);
        if (processed) webStorage.channelMessages[id].push(processed);
    });
    renderRoomStream();

    // 이 방에 새 메시지가 올라오는지 실시간으로 구독 (본인이 보낸 메시지도 여기로 되돌아옴)
    subscribeToRoomMessages(id, (newMsg) => {
        if (webStorage.selectedRoomId !== id) return;

        if (!webStorage.channelMessages[id]) {
            webStorage.channelMessages[id] = [];
        }

        // 이미 추가된 메시지(본인이 보내서 즉시 렌더링된 경우)는 중복 추가 방지
        const already = webStorage.channelMessages[id].some(m => m.id === newMsg.id);
        if (already) return;

        // /강퇴, /청소(방장) 시스템 마커 메시지는 여기서 특수 처리됨
        const processed = processIncomingRoomMessage(id, newMsg);
        if (processed) webStorage.channelMessages[id].push(processed);
        renderRoomStream();

        // 상대방이 보낸 메시지면 알림음 + (백그라운드 탭일 때) 제목 깜빡임
        notifyNewRoomMessage(newMsg);
    });
    subscribeToRoomParticipants(id, () => {
        if (webStorage.selectedRoomId !== id) return;
        refreshRoomParticipants(id);
    });

    // 방에 머무는 동안 주기적으로 생존 신호 전송
    // (탭이 죽거나 인터넷이 끊겨서 pagehide조차 못 뜨는 경우, 서버가
    //  일정 시간 신호 없는 사용자를 자동 정리할 수 있게 함)
    if (heartbeatInterval) clearInterval(heartbeatInterval);
    heartbeatInterval = setInterval(() => {
        recordRoomPresence(id); // 프레즌스도 같이 갱신 (/방랭킹의 "실시간 접속중" 판정 기준)
        refreshRoomParticipants(id); // 방 인원 리스트도 같은 주기로 갱신
    }, 20000);
}

// 방 인원 리스트를 조회해서 좌측 사이드바에 렌더링
async function refreshRoomParticipants(roomId) {
    const listEl = document.getElementById('room-participant-list');
    const countEl = document.getElementById('room-participant-count');
    if (!listEl || webStorage.selectedRoomId !== roomId) return;

    const participants = await getRoomParticipants(roomId);

    if (countEl) countEl.innerText = participants.length;
    listEl.innerHTML = "";

    if (!participants.length) {
        listEl.innerHTML = '<p class="room-participant-empty">아직 아무도 없습니다.</p>';
        return;
    }

    participants.forEach(p => {
        const item = document.createElement('div');
        item.className = `room-participant-item${p.is_host ? ' is-host' : ''}`;

        const avatar = document.createElement('span');
        avatar.className = 'room-participant-avatar';
        avatar.innerText = (p.nickname || '?').charAt(0);
        item.appendChild(avatar);

        const name = document.createElement('span');
        name.className = 'room-participant-name';
        name.innerText = p.nickname;
        item.appendChild(name);

        if (p.is_host) {
            const crown = document.createElement('span');
            crown.className = 'room-participant-crown';
            crown.innerText = '👑';
            crown.setAttribute('aria-hidden', 'true');
            item.appendChild(crown);
        }

        listEl.appendChild(item);
    });
}

// 서버에서 온 메시지 중 /강퇴, /청소(방장) 가 심어놓은 시스템 마커를 해석.
// - '__CLEAR__' : 방장이 전체 청소 -> 내 화면도 비우고, "방이 청소되었습니다" 시스템 메시지로 교체
// - '__KICK__:유저id:닉네임' : 강퇴 알림 -> 내가 강퇴 대상이면 강제 퇴장, 아니면 친근한 문구로 치환
// 그 외 메시지는 그대로 반환
function processIncomingRoomMessage(roomId, m) {
    if (m.message_type === 'system' && typeof m.message === 'string') {
        if (m.message === '__CLEAR__') {
            webStorage.channelMessages[roomId] = [];
            return { ...m, message: '🧹 방이 청소되었습니다.' };
        }

        if (m.message.startsWith('__KICK__:')) {
            const rest = m.message.slice('__KICK__:'.length);
            const targetUserId = rest.slice(0, 36); // uuid는 항상 36자
            const targetNickname = rest.slice(37);

            if (targetUserId === getCachedSenderId()) {
                alert('방장에 의해 강퇴되었습니다. 이 방에는 다시 입장할 수 없습니다.');
                exitChatRoomLocalOnly();
                return null;
            }

            return { ...m, message: `${targetNickname}님이 강퇴되었습니다.` };
        }
    }
    return m;
}

async function exitChatRoom() {
    const roomId = webStorage.selectedRoomId;

    stopTitleBlink(); // 방을 나가면 깜빡이던 제목도 원래대로 정리
    unsubscribeFromRoomMessages();
    unsubscribeFromRoomParticipants();
    
    if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
    }

    webStorage.selectedRoomId = null;
    const overlay = document.getElementById('room-chat-box');
    if (overlay) overlay.classList.add('hidden');
    setHeaderToListMode();   // ← 이 줄 추가
    resetRoomListScroll(); // 채팅 중 밀렸던 스크롤을 목록 최상단으로 복원

    // 확성기 패널을 다시 보이게 하고 방 인원 리스트는 숨김
    document.querySelector('.megaphone-panel')?.classList.remove('hidden');
    document.getElementById('room-participant-panel')?.classList.add('hidden');

    if (roomId) {
        await clearRoomPresence(roomId);
        await leaveChatRoom(roomId);
        await loadChannelList();
    }
}

function exitChatRoomLocalOnly() {
    stopTitleBlink();
    unsubscribeFromRoomMessages();

    if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
    }

    webStorage.selectedRoomId = null;
    const overlay = document.getElementById('room-chat-box');
    if (overlay) overlay.classList.add('hidden');
    setHeaderToListMode();
    resetRoomListScroll(); // 채팅 중 밀렸던 스크롤을 목록 최상단으로 복원

    document.querySelector('.megaphone-panel')?.classList.remove('hidden');
    document.getElementById('room-participant-panel')?.classList.add('hidden');

    loadChannelList();
}

// 채팅방 안에서 스크롤이 내려간 채로 나가면, 뒤에 있던 방 목록/페이지 스크롤도
// 같이 밀려있는 상태로 보이는 문제를 막기 위해 방을 나갈 때 스크롤을 최상단으로 복원.
// (room-list-wrapper 자체 스크롤 + 페이지/스테이지 스크롤 둘 다 대비해서 리셋)
function resetRoomListScroll() {
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;

    document.getElementById('room-list-wrapper')?.scrollTo(0, 0);
    document.querySelector('.stage-content')?.scrollTo(0, 0);
    document.querySelector('.app-stage')?.scrollTo(0, 0);
}

/* ==========================================================================
   비밀번호 확인 모달 (실제 검증은 supabase RPC verify_room_password 호출)
   ========================================================================== */
function openPasswordModal() {
    document.getElementById('pw-modal-input').value = '';
    document.getElementById('pw-modal-error').classList.add('hidden');
    document.getElementById('pw-modal-overlay').classList.remove('hidden');
    document.getElementById('pw-modal-input').focus();
}

function closePasswordModal() {
    webStorage.pendingRoomId = null;
    document.getElementById('pw-modal-overlay').classList.add('hidden');
}

async function confirmRoomPassword() {
    const roomId = webStorage.pendingRoomId;
    if (!roomId) return;

    const inputPw = document.getElementById('pw-modal-input').value;

    // 프론트에서는 값을 검사하지 않고, 그대로 supabase RPC에 넘겨서 서버(DB) 쪽에서 해시 비교
    const result = await verifyRoomPassword(roomId, inputPw);

    if (result.ok) {
        document.getElementById('pw-modal-overlay').classList.add('hidden');
        webStorage.pendingRoomId = null;
        openRoomDirectly(roomId);
        return;
    }

    if (result.reason === 'room_gone') {
        // 새로고침을 안 해서 목록엔 남아있지만 실제로는 이미 사라진 방
        document.getElementById('pw-modal-overlay').classList.add('hidden');
        webStorage.pendingRoomId = null;
        alert('존재하지 않는 방입니다.');
        await loadChannelList();
        return;
    }

    document.getElementById('pw-modal-error').classList.remove('hidden');
}

/* ==========================================================================
   채팅 스트림 (supabase chat_messages 기반 실시간 대화)
   ========================================================================== */
function renderRoomStream() {
    const stream = document.getElementById('room-messages');
    if (!stream || !webStorage.selectedRoomId) return;

    stream.innerHTML = "";
    const msgs = webStorage.channelMessages[webStorage.selectedRoomId] || [];
    const myId = getCachedSenderId();

    let lastSenderId = null; // 직전에 렌더링된 '일반 메시지'의 발신자 id 추적

    msgs.forEach(m => {
        // 시스템 알림(입장/퇴장/강퇴/청소)은 그대로 표시하고, 발신자 연속 여부 추적은 리셋
        if (m.message_type === 'system') {
            const notice = document.createElement('div');
            notice.className = 'system-notice';
            notice.innerText = m.message;
            stream.appendChild(notice);
            lastSenderId = null; // 시스템 알림 다음에는 무조건 이름을 다시 보여줌
            return;
        }

        // 명령어 실행 결과
        // - sender_id가 없으면: 나에게만 보이는 로컬 전용 메시지 (사용법 안내, 오류, /차단 결과 등 - DB에 저장되지 않음)
        // - sender_id가 있으면: DB(chat_messages)에 저장되어 방 전체에 공개된 명령어 결과 -> 채팅처럼 박스로 표시
        if (m.message_type === 'command') {
            if (!m.sender_id) {
                const notice = document.createElement('div');
                notice.className = 'command-notice-private';
                notice.innerText = m.message;
                stream.appendChild(notice);
                lastSenderId = null;
                return;
            }

            const isMe = m.sender_id === myId;
            const row = document.createElement('div');
            row.className = `command-result-row ${isMe ? 'mine' : 'other'}`;

            // 채팅 말풍선처럼 닉네임을 박스 "위"에 먼저 표시
            const nameEl = document.createElement('div');
            nameEl.className = 'command-result-sender-name';
            nameEl.innerText = isMe ? '나' : (m.sender_name || '익명');
            row.appendChild(nameEl);

            // 메시지의 첫 줄 = 제목(색깔/테마 적용), 나머지 줄 = 상세 내역
            const msgLines = String(m.message).split('\n');
            const titleLine = msgLines[0] || '';
            const detailLines = msgLines.slice(1);

            const card = document.createElement('span');
            card.className = `command-result-card ${getCommandResultTheme(titleLine)}`;

            const titleEl = document.createElement('div');
            titleEl.className = 'command-result-title';
            titleEl.innerText = titleLine;
            card.appendChild(titleEl);

            detailLines.forEach(line => {
                if (line === '') return;
                const lineEl = document.createElement('div');
                lineEl.className = 'command-result-detail-line';
                lineEl.innerText = line;
                card.appendChild(lineEl);
            });

            row.appendChild(card);
            stream.appendChild(row);
            lastSenderId = null;
            return;
        }

        const isMe = m.sender_id === myId;
        const isSameSenderAsBefore = m.sender_id === lastSenderId;

        const div = document.createElement('div');
        div.className = isMe ? 'chat-bubble-me' : 'chat-bubble-other';

        // 직전 메시지와 발신자가 같으면(이름이 다시 안 뜨는 경우) 위 간격을 좁힘
        if (isSameSenderAsBefore) {
            div.classList.add('consecutive');
        }

        // 상대방 메시지이면서, 직전 메시지와 발신자가 다를 때만 이름(+사진) 표시
        if (!isMe && !isSameSenderAsBefore) {
            const nameRow = document.createElement('div');
            nameRow.className = 'chat-sender-row';

            const avatarImg = document.createElement('img');
            avatarImg.className = 'chat-sender-avatar';
            avatarImg.src = m.avatar_url || DEFAULT_AVATAR_SRC;
            avatarImg.alt = '';
            avatarImg.loading = 'lazy';
            // 사진 URL이 깨져있거나(삭제된 파일 등) 로드 실패 시 기본 이미지로 대체
            avatarImg.onerror = () => { avatarImg.onerror = null; avatarImg.src = DEFAULT_AVATAR_SRC; };
            nameRow.appendChild(avatarImg);

            const nameEl = document.createElement('div');
            nameEl.className = 'chat-sender-name';
            nameEl.innerText = m.sender_name || '익명';
            nameRow.appendChild(nameEl);

            div.appendChild(nameRow);
        }

        if (m.message_type === 'image') {
            const img = document.createElement('img');
            img.className = 'chat-image-content';
            img.src = m.message;
            img.alt = '전송된 이미지';
            img.loading = 'lazy';
            // 이미지는 로딩 전엔 높이가 거의 0이라, 아래 stream.scrollTop 계산 시점엔
            // 아직 실제 크기가 반영 안 됨. 로드가 끝난 뒤(높이가 커진 뒤) 다시 한번 맨 아래로 내려줌
            img.onload = () => { stream.scrollTop = stream.scrollHeight; };
            div.appendChild(img);
        } else {
            const span = document.createElement('span');
            span.innerText = m.message;
            div.appendChild(span);
        }

        stream.appendChild(div);
        lastSenderId = m.sender_id;
    });

    stream.scrollTop = stream.scrollHeight;
}

async function sendRoomMessage() {
    const input = document.getElementById('room-input');
    const val = input.value.trim();
    if (!val || !webStorage.selectedRoomId) return;

    input.value = "";

    // "/"로 시작하면 채팅으로 전송되지 않고 명령어로 처리됨 (DB에 저장 안 됨)
    if (val.startsWith('/')) {
        await handleRoomCommand(val);
        return;
    }

    const roomId = webStorage.selectedRoomId;
    const sentMsg = await sendRoomMessageRemote(roomId, val);

    if (!sentMsg) {
        alert('메시지 전송에 실패했습니다. 잠시 후 다시 시도해주세요.');
        return;
    }

    // 내 메시지는 realtime 왕복을 기다리지 않고 즉시 화면에 반영
    if (webStorage.selectedRoomId === roomId) {
        if (!webStorage.channelMessages[roomId]) webStorage.channelMessages[roomId] = [];
        const already = webStorage.channelMessages[roomId].some(m => m.id === sentMsg.id);
        if (!already) {
            webStorage.channelMessages[roomId].push(sentMsg);
            renderRoomStream();
        }
    }
}

// [추가] 채팅방 사진 버튼 - 파일 선택 즉시 imgbb 업로드 후 이미지 메시지로 전송
async function handleRoomImageSelect(event) {
    const file = event.target.files[0];
    event.target.value = ""; // 같은 파일을 다시 선택해도 onchange가 또 발동하도록 초기화

    if (!file || !webStorage.selectedRoomId) return;

    if (!isLoggedIn()) {
        alert('로그인 후 이용해주세요.');
        window.location.href = '/login.html';
        return;
    }

    const roomId = webStorage.selectedRoomId;

    try {
        const sentMsg = await sendRoomImageMessage(roomId, file);
        if (!sentMsg) {
            alert('이미지 전송에 실패했습니다. 잠시 후 다시 시도해주세요.');
            return;
        }

        // 내 메시지는 realtime 왕복을 기다리지 않고 즉시 화면에 반영 (텍스트 전송과 동일한 패턴)
        if (webStorage.selectedRoomId === roomId) {
            if (!webStorage.channelMessages[roomId]) webStorage.channelMessages[roomId] = [];
            const already = webStorage.channelMessages[roomId].some(m => m.id === sentMsg.id);
            if (!already) {
                webStorage.channelMessages[roomId].push(sentMsg);
                renderRoomStream();
            }
        }
    } catch (err) {
        console.error('이미지 업로드 오류:', err);
        alert(err.message || '이미지 업로드 중 문제가 발생했습니다. 잠시 후 다시 시도해주세요.');
    }
}

function handleKey(e, scope) {
    if (e.key === 'Enter') {
        if (scope === 'room') sendRoomMessage();
        if (scope === 'pwmodal') confirmRoomPassword();
    }
}

function setHeaderToListMode() {
    const titleEl = document.getElementById('view-header-title');
    const btnEl = document.getElementById('room-header-action-btn');
    if (titleEl) titleEl.innerText = '채팅방 개설 및 접속';
    if (btnEl) {
        btnEl.innerText = '개설하기';
        btnEl.className = 'action-btn create-room-btn';
        btnEl.onclick = showRoomCreateForm;
    }
}

function setHeaderToRoomMode(roomTitle) {
    const titleEl = document.getElementById('view-header-title');
    const btnEl = document.getElementById('room-header-action-btn');
    if (titleEl) titleEl.innerText = roomTitle;
    if (btnEl) {
        btnEl.innerText = '나가기';
        btnEl.className = 'close-btn';
        btnEl.onclick = exitChatRoom;
    }

    // 모바일에서는 채팅창(.channel-chat-overlay)이 위 헤더를 가려버려서
    // 대신 노출되는 채팅창 내부 헤더에도 같은 제목을 반영
    const overlayTitleEl = document.getElementById('room-overlay-title');
    if (overlayTitleEl) overlayTitleEl.innerText = roomTitle;
}

/* ==========================================================================
   채팅방 명령어 ( / 로 시작하는 메시지는 위 sendRoomMessage에서 이쪽으로 넘어옴 )
   ========================================================================== */

const ROOM_COMMAND_HELP_TEXT =
`📖 전체 명령어
/강퇴 [닉네임] - 방장이 해당 유저를 강제 퇴장 (재입장 불가)
/차단 [닉네임] - 해당 유저를 30일간 차단 (내 방 입장 불가)
/잔액 - 지갑 + 은행 예치금 확인
/도박 [100젬 이상] - 성공 시 베팅액의 2배 획득 (확률 30~70% 랜덤)
/돈줘 - 출석체크로 젬 받기 (하루 1회)
/복권 - 복권 1장 구매 (100젬, 매주 일요일 오전 9시 추첨/게시판 발표)
/청소 - 방장이면 전체 대화 삭제, 참여자면 내 화면만 지움
/방랭킹 - 현재 방에 있는 유저 젬 순위 TOP5
/전체랭킹 - 전체 유저 젬 순위 TOP5
/입금 [젬 수] - 은행에 젬 입금 (1시간마다 0.01% 이자)
/출금 [젬 수] - 은행에서 젬 출금
/송금 [닉네임] [젬 수] - 다른 유저에게 젬 송금`;

// 명령어 결과 카드 첫 줄(제목) 문구에 따라 색상 테마 클래스를 정함
function getCommandResultTheme(title) {
    if (title.includes('잔액체크')) return 'cmd-theme-balance';
    if (title.includes('도박 성공')) return 'cmd-theme-gamble-win';
    if (title.includes('도박 실패')) return 'cmd-theme-gamble-lose';
    if (title.includes('출석체크 완료')) return 'cmd-theme-checkin';
    if (title.includes('출석체크')) return 'cmd-theme-checkin-info';
    if (title.includes('복권')) return 'cmd-theme-lotto';
    if (title.includes('방랭킹')) return 'cmd-theme-room-rank';
    if (title.includes('전체랭킹')) return 'cmd-theme-global-rank';
    if (title.includes('입금')) return 'cmd-theme-deposit';
    if (title.includes('출금')) return 'cmd-theme-withdraw';
    if (title.includes('송금')) return 'cmd-theme-transfer';
    return 'cmd-theme-default';
}

// 명령어 결과 상세 내역에 넣을 내 닉네임 (프로필 패널의 닉네임 입력값을 사용)
function getMyDisplayNickname() {
    const el = document.getElementById('profile-nickname');
    const val = el && el.value ? el.value.trim() : '';
    return val || '나';
}

// 나에게만 보이는 로컬 전용 명령어 결과 메시지 (DB에 저장되지 않음)
function pushLocalCommandNotice(text) {
    const roomId = webStorage.selectedRoomId;
    if (!roomId) return;

    if (!webStorage.channelMessages[roomId]) {
        webStorage.channelMessages[roomId] = [];
    }

    webStorage.channelMessages[roomId].push({
        id: `local-${Date.now()}-${Math.random()}`,
        message_type: 'command',
        message: text
    });

    renderRoomStream();
}

// 명령어 "실행 결과"를 방 전체에 공개로 전송 (실제 채팅 메시지로 DB에 저장됨 -> 다른 사람에게도 보임)
// /차단 은 여기 쓰지 않고 pushLocalCommandNotice로만 처리함 (나에게만 보여야 함)
// ⚠️ DEPRECATED: 더 이상 이 함수를 호출하는 곳이 없음.
// post_command_result RPC의 authenticated 실행 권한을 서버에서 회수했기 때문에
// (anti-forgery-schema.sql 참고) 이 함수를 호출하면 이제 항상 권한 오류가 남.
// 모든 명령어가 pushServerCommandMessage()로 옮겨감 - 새 명령어를 추가할 때도
// 이 함수 대신 서버 RPC 안에서 메시지를 직접 만들어 반환하는 패턴을 쓸 것.
async function pushRoomCommandResult(text) {
    const roomId = webStorage.selectedRoomId;
    if (!roomId) return;

    const row = await postCommandResultRemote(roomId, text);

    if (!row) {
        // 공개 전송에 실패해도 최소한 나에게는 결과를 보여줌
        pushLocalCommandNotice(text);
        return;
    }

    if (!webStorage.channelMessages[roomId]) webStorage.channelMessages[roomId] = [];
    const already = webStorage.channelMessages[roomId].some(m => m.id === row.id);
    if (!already) {
        webStorage.channelMessages[roomId].push(row);
        renderRoomStream();
    }
}

// ⚠️ DEPRECATED: 랭킹 텍스트를 이제 get_room_ranking/get_global_ranking RPC가
// 서버 안에서 직접 만들기 때문에 더 이상 호출되지 않음. (안전한 위치 참고용으로만 남김)
function formatRankingText(title, list) {
    if (!list || list.length === 0) {
        return `${title}\n(아직 데이터가 없습니다)`;
    }
    const lines = list.map((row, i) => `${i + 1}. ${row.nickname} - ${Number(row.gems).toLocaleString()}젬`);
    return `${title}\n${lines.join('\n')}`;
}

// 서버 RPC가 이미 chat_messages에 저장까지 마치고 돌려준 메시지 row를 화면에 반영.
// (서버가 검증된 값으로 직접 만든 메시지이므로, 클라이언트가 텍스트를 다시
//  만들거나 post_command_result로 재전송할 필요가 없음 -> 위조 경로 자체가 없음)
function pushServerCommandMessage(roomId, msgRow) {
    if (!msgRow) return;
    if (!webStorage.channelMessages[roomId]) webStorage.channelMessages[roomId] = [];
    const already = webStorage.channelMessages[roomId].some(m => m.id === msgRow.id);
    if (!already) {
        webStorage.channelMessages[roomId].push(msgRow);
        renderRoomStream();
    }
}

async function handleRoomCommand(raw) {
    const roomId = webStorage.selectedRoomId;
    if (!roomId) return;

    const trimmed = raw.trim();

    if (trimmed === '/') {
        pushLocalCommandNotice(ROOM_COMMAND_HELP_TEXT);
        return;
    }

    const spaceIdx = trimmed.indexOf(' ');
    const cmd = spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx);
    const arg = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1).trim();

    switch (cmd) {
        case '/강퇴': {
            if (!arg) { pushLocalCommandNotice('사용법: /강퇴 [닉네임]'); return; }
            const result = await kickRoomUser(roomId, arg);
            if (!result.ok) {
                pushLocalCommandNotice(`⚠️ ${result.error}`);
                return;
            }
            // kick_room_user RPC가 이미 '__KICK__:유저id:닉네임' 시스템 메시지를
            // chat_messages에 직접 insert해두었고, 이건 realtime 구독 -> processIncomingRoomMessage()
            // 에서 방의 모든 사람에게 "OOO님이 강퇴되었습니다." 로 자동 표시됨 (위조 불가능,
            // post_command_result를 거치지 않는 안전한 경로). 그래서 여기서 추가로 공개
            // 메시지를 보낼 필요가 없고, 실행한 사람에게만 짧은 확인만 띄워주면 됨.
            pushLocalCommandNotice(`✅ ${result.targetNickname}님을 강퇴했습니다.`);
            break;
        }

        case '/차단': {
            if (!arg) { pushLocalCommandNotice('사용법: /차단 [닉네임]'); return; }
            const result = await blockUserRemote(arg);
            pushLocalCommandNotice(result.ok
                ? `✅ ${arg}님을 30일간 차단했습니다. (내가 만든 방에 입장 불가)`
                : `⚠️ ${result.error}`);
            break;
        }

        case '/잔액': {
            const result = await checkMyBalancePublic(roomId);
            if (!result.ok) { pushLocalCommandNotice(`⚠️ ${result.error}`); return; }
            pushServerCommandMessage(roomId, result.chatMessage);
            break;
        }

        case '/도박': {
            const amount = Number(arg);
            if (!arg || !Number.isInteger(amount) || amount < 100) {
                pushLocalCommandNotice('사용법: /도박 [100젬 이상, 정수]');
                return;
            }
            const result = await gambleGems(roomId, amount);
            if (!result.ok) { pushLocalCommandNotice(`⚠️ ${result.error}`); return; }
            pushServerCommandMessage(roomId, result.chatMessage);
            break;
        }

        case '/돈줘': {
            const status = await fetchMyCheckinStatus();
            if (status.checkedToday) {
                pushLocalCommandNotice('📅 출석체크 안내\n오늘은 이미 출석체크를 완료했습니다.');
                return;
            }
            const result = await performDailyCheckin(roomId);
            if (!result.ok) { pushLocalCommandNotice(`⚠️ ${result.error}`); return; }
            pushServerCommandMessage(roomId, result.chatMessage);
            break;
        }

        case '/복권': {
            const result = await buyLottoTicket(roomId);
            if (!result.ok) { pushLocalCommandNotice(`⚠️ ${result.error}`); return; }
            pushServerCommandMessage(roomId, result.chatMessage);
            break;
        }

        case '/청소': {
            // 방장이면 서버에서 전체 삭제 (성공 시 __CLEAR__ 마커가 realtime으로 돌아와 모두의 화면을 지움)
            // 방장이 아니면 RPC가 에러를 던지고, 이 경우 내 화면만 로컬로 지움
            const result = await clearRoomChatRemote(roomId);
            if (!result.ok) {
                webStorage.channelMessages[roomId] = [];
                renderRoomStream();
                pushLocalCommandNotice('🧹 내 화면의 대화 내용을 지웠습니다.');
            }
            break;
        }

        case '/방랭킹': {
            const result = await getRoomRanking(roomId);
            if (!result.ok) { pushLocalCommandNotice(`⚠️ ${result.error}`); return; }
            pushServerCommandMessage(roomId, result.chatMessage);
            break;
        }

        case '/전체랭킹': {
            const result = await getGlobalRanking(roomId);
            if (!result.ok) { pushLocalCommandNotice(`⚠️ ${result.error}`); return; }
            pushServerCommandMessage(roomId, result.chatMessage);
            break;
        }

        case '/입금': {
            const amount = Number(arg);
            if (!arg || !Number.isInteger(amount) || amount <= 0) {
                pushLocalCommandNotice('사용법: /입금 [젬 수]');
                return;
            }
            const result = await bankDeposit(roomId, amount);
            if (!result.ok) { pushLocalCommandNotice(`⚠️ ${result.error}`); return; }
            pushServerCommandMessage(roomId, result.chatMessage);
            break;
        }

        case '/출금': {
            const amount = Number(arg);
            if (!arg || !Number.isInteger(amount) || amount <= 0) {
                pushLocalCommandNotice('사용법: /출금 [젬 수]');
                return;
            }
            const result = await bankWithdraw(roomId, amount);
            if (!result.ok) { pushLocalCommandNotice(`⚠️ ${result.error}`); return; }
            pushServerCommandMessage(roomId, result.chatMessage);
            break;
        }

        case '/송금': {
            // "/송금 닉네임 100" -> 마지막 토큰이 젬 수, 나머지가 닉네임 (닉네임에 공백이 섞여 있어도 대응)
            const parts = arg.split(/\s+/).filter(Boolean);
            if (parts.length < 2) {
                pushLocalCommandNotice('사용법: /송금 [닉네임] [젬 수]');
                return;
            }

            const amountStr = parts[parts.length - 1];
            const targetNickname = parts.slice(0, -1).join(' ');
            const amount = Number(amountStr);

            if (!targetNickname || !Number.isInteger(amount) || amount <= 0) {
                pushLocalCommandNotice('사용법: /송금 [닉네임] [젬 수] (젬 수는 1 이상의 정수)');
                return;
            }

            const myNickname = getMyDisplayNickname();
            if (targetNickname === myNickname) {
                pushLocalCommandNotice('⚠️ 자기 자신에게는 송금할 수 없습니다.');
                return;
            }

            const result = await sendGems(roomId, targetNickname, amount);
            if (!result.ok) { pushLocalCommandNotice(`⚠️ ${result.error}`); return; }
            pushServerCommandMessage(roomId, result.chatMessage);
            break;
        }

        default:
            pushLocalCommandNotice('알 수 없는 명령어입니다. "/" 를 입력하면 전체 명령어를 볼 수 있습니다.');
    }
}
