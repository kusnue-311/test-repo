// ==========================================================================
// Supabase 클라이언트 초기화
// ==========================================================================
const SUPABASE_URL = "https://pmoxmrzjflqqwsiacwrs.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBtb3htcnpqZmxxcXdzaWFjd3JzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQwMjcyOTcsImV4cCI6MjA5OTYwMzI5N30.cEiAeN22YDc-dV77DAZulr-1pigOuOG3Ttmjq_zgqdI";

const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// ==========================================================================
// 카카오 로그인 / 로그아웃
// ==========================================================================
async function signInWithKakao() {
    const { error } = await supabaseClient.auth.signInWithOAuth({
        provider: 'kakao',
        options: {
            // 로그인 완료 후 돌아올 주소. 배포 도메인이 바뀌면 이 부분도 신경써야 함
            // (Supabase 대시보드 Authentication > URL Configuration의 Redirect URLs에도 등록 필요)
            redirectTo: window.location.origin + '/index.html'
        }
    });

    if (error) {
        console.error('카카오 로그인 오류:', error);
        alert('로그인 중 문제가 발생했습니다. 잠시 후 다시 시도해주세요.');
    }
}

async function signInWithGoogle() {
    const { error } = await supabaseClient.auth.signInWithOAuth({
        provider: 'google',
        options: {
            // 카카오 로그인과 동일하게 로그인 완료 후 메인으로 복귀
            redirectTo: window.location.origin + '/index.html'
        }
    });

    if (error) {
        console.error('구글 로그인 오류:', error);
        alert('로그인 중 문제가 발생했습니다. 잠시 후 다시 시도해주세요.');
    }
}

async function signOutUser() {
    // [중요] 로그아웃(auth.signOut())을 먼저 해버리면 세션이 곧바로 사라지고,
    // 그 뒤에 실행되는 clear_room_presence 등 auth.uid()가 필요한 RPC들이
    // "로그인 안 됨"으로 판단해서 조용히 아무것도 안 하고 리턴해버림
    // (그래서 방 인원 목록에 최대 90초간 유령처럼 남아있는 버그가 있었음).
    // 그래서 세션이 아직 살아있는 지금, 로그아웃 전에 먼저 방/대기열부터 정리함.
    try {
        if (typeof webStorage !== 'undefined' && webStorage.selectedRoomId && typeof exitChatRoom === 'function') {
            await exitChatRoom(); // 채팅 채널(방) 안에 있었다면 정리
        }
        if (typeof currentRandomRoomId !== 'undefined' && currentRandomRoomId && typeof leaveRandomRoom === 'function') {
            const rid = currentRandomRoomId;
            currentRandomRoomId = null;
            if (typeof unsubscribeFromRandomRoomMessages === 'function') unsubscribeFromRandomRoomMessages();
            if (typeof unsubscribeFromRandomRoomStatus === 'function') unsubscribeFromRandomRoomStatus();
            await leaveRandomRoom(rid);
            document.getElementById('state-chat')?.classList.add('hidden');
            document.getElementById('state-start')?.classList.remove('hidden');
        }
        if (typeof isSearching !== 'undefined' && isSearching && typeof leaveRandomQueue === 'function') {
            isSearching = false;
            if (typeof unsubscribeFromRandomQueue === 'function') unsubscribeFromRandomQueue();
            await leaveRandomQueue();
            document.getElementById('state-loading')?.classList.add('hidden');
            document.getElementById('state-start')?.classList.remove('hidden');
        }
    } catch (err) {
        console.error('로그아웃 전 방 정리 중 오류:', err);
    }

    const { error } = await supabaseClient.auth.signOut();
    if (error) {
        console.error('로그아웃 오류:', error);
    }
}

// ==========================================================================
// navbar 우측 로그인 영역 렌더링
// ==========================================================================
function renderAuthZone(session) {
    const zone = document.getElementById('navbar-auth-zone');
    if (!zone) return;

    if (session && session.user) {
        const nickname = cachedSenderName || '사용자';

        // [보안 수정] nickname은 profiles.nickname 또는 카카오 계정 이름(둘 다 사용자가
        // 직접 통제 가능한 값)이라, innerHTML에 문자열로 그대로 꽂으면 XSS로 이어짐.
        // 태그를 만들고 textContent로 값을 넣어서 항상 순수 텍스트로만 렌더링되게 함.
        zone.innerHTML = `
            <div class="auth-user-info">
                <span class="auth-user-name"></span>
                <button class="nav-login-btn auth-logout-btn" onclick="signOutUser()">로그아웃</button>
            </div>
        `;
        zone.querySelector('.auth-user-name').textContent = `${nickname}님`;
    } else {
        zone.innerHTML = `<button class="nav-login-btn" onclick="window.location.href='/login.html'">로그인</button>`;
    }
}

// ==========================================================================
// 현재 접속자 식별 (로그인 계정 또는 게스트) - 채팅 "내 메시지" 구분용
// ==========================================================================
let cachedSenderId = null;
let cachedSenderName = null;
let cachedSession = null; // 채팅/방 입장 등을 로그인 사용자만 하도록 제한하기 위한 세션 캐시

async function updateCachedSender(session) {
    cachedSession = session || null;

    if (session && session.user) {
        cachedSenderId = session.user.id;

        // 카카오 메타데이터 닉네임을 우선 fallback으로 잡아둠
        const meta = session.user.user_metadata || {};
        const kakaoNickname = meta.name || meta.full_name || meta.nickname || meta.preferred_username || meta.user_name || '사용자';

        // profiles 테이블에 사용자가 직접 설정한 닉네임이 있으면 그걸 우선 사용
        const { data: profile, error } = await supabaseClient
            .from('profiles')
            .select('nickname')
            .eq('user_id', session.user.id)
            .maybeSingle();

        if (error) {
            console.error('닉네임 조회 오류:', error);
        }

        cachedSenderName = (profile && profile.nickname && profile.nickname.trim()) ? profile.nickname.trim() : kakaoNickname;
    } else {
        cachedSenderId = null;
        cachedSenderName = null;
    }
}

// 다른 파일(main-logic.js)에서 "이 메시지가 내 메시지인지" 동기적으로 확인할 때 사용
function getCachedSenderId() {
    return cachedSenderId;
}

// 로그인 여부를 동기적으로 확인 (채팅방 입장/전송/개설 전 클라이언트 측 1차 체크용)
// 실제 접근 제어는 반드시 서버(RLS/RPC)에서도 이루어져야 함 — 아래 SQL 참고
function isLoggedIn() {
    return !!(cachedSession && cachedSession.user);
}

// ==========================================================================
// 필터링 위반(경고 5회 / 정지 8회) 공통 에러 처리
//
// 방 제목(create_chat_room) / 온로그(create_log) / 게시판(create_board_post,
// update_board_post) RPC가 금지어에 걸리면 서버가 다음 형태의 메시지를 던짐:
//   - 'WARN5|문구'                -> 이번이 5번째 위반
//   - 'SUSPENDED|타입|만료시각ISO' -> 이번이 8번째 위반이라 해당 기능 2일 정지
// 그 외에는 평소처럼 일반 문구(예: "방 제목에 사용할 수 없는 단어가...")가 그대로 옴.
//
// 이 함수가 true를 반환하면 이미 alert까지 다 띄운 것이므로, 호출부는
// result.error를 별도로 다시 alert할 필요가 없음. false면 일반 에러이므로
// 호출부에서 기존처럼 alert(result.error)를 이어서 하면 됨.
// ==========================================================================
function handleFilterViolationError(errorMessage) {
    if (!errorMessage) return false;

    if (errorMessage.startsWith('SUSPENDED|')) {
        const parts = errorMessage.split('|');
        const untilRaw = parts[2];
        const untilDate = untilRaw ? new Date(untilRaw) : null;
        const untilLabel = (untilDate && !isNaN(untilDate.getTime()))
            ? `\n(해제 시각: ${untilDate.toLocaleString('ko-KR')})`
            : '';
        alert(`반복적인 부적절한 표현 사용으로 인해 이 기능은 이용이 제한됩니다.${untilLabel}`);
        return true;
    }

    if (errorMessage.startsWith('WARN5|')) {
        alert('부적절한 표현이 포함되어 있습니다. 타인을 존중하는 언어를 사용해 주세요');
        return true;
    }

    return false;
}

// 방 제목 / 온로그 내용 / 게시글 제목·내용을 실제로 저장하기 "전에" 먼저 호출해서
// 금지어 포함 여부 + 위반 횟수(5회 경고/8회 정지)를 확인하는 사전 검사 함수.
//
// [중요] 이 검사(및 위반 기록)는 반드시 실제 저장 RPC(create_chat_room 등)와는
// 별도의 네트워크 요청 = 별도의 트랜잭션으로 이뤄져야 함. 같은 트랜잭션 안에서
// "위반 기록 -> 곧바로 실패 처리"를 하면 실패 처리 시 트랜잭션이 롤백되면서
// 방금 기록한 위반 카운트까지 함께 사라지기 때문 (실제로 발생했던 버그).
//
// 반환값: { blocked, warn, suspended, suspendedUntil, message }
async function checkFilterViolation(violationType, text) {
    const { data, error } = await supabaseClient.rpc('check_filter_violation', {
        p_violation_type: violationType,
        p_text: text
    });

    if (error) {
        console.error('필터링 사전 검사 오류:', error);
        // 검사 자체가 실패해도 일단 통과시킴 - 실제 저장 RPC 쪽에 남아있는
        // contains_banned_word 검사가 최종 방어선 역할을 함
        return { blocked: false };
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) return { blocked: false };

    return {
        blocked: !!row.blocked,
        warn: !!row.warn,
        suspended: !!row.suspended,
        suspendedUntil: row.suspended_until,
        message: row.message
    };
}

// ==========================================================================
// 내 프로필 (닉네임/나이/성별/지역)
// ==========================================================================

// 내 프로필 조회 (없으면 null 반환 - 아직 저장 전인 최초 유저)
async function fetchMyProfile() {
    if (!isLoggedIn()) return null;

    const { data, error } = await supabaseClient
        .from('profiles')
        .select('nickname, age, gender, region, nickname_changed_at, avatar_url')
        .eq('user_id', cachedSession.user.id)
        .maybeSingle();

    if (error) {
        console.error('프로필 조회 오류:', error);
        return null;
    }
    return data;
}

// 내 프로필 저장 (닉네임 중복/3일 변경 제한 등은 save_profile RPC 안에서 검증됨)
// 반환값: { ok: true, data } | { ok: false, error }
async function saveMyProfile(profile) {
    if (!isLoggedIn()) {
        return { ok: false, error: '로그인이 필요합니다.' };
    }

    const { data, error } = await supabaseClient.rpc('save_profile', {
        p_nickname: profile.nickname,
        p_age: profile.age,
        p_gender: profile.gender,
        p_region: profile.region
    });

    if (error) {
        console.error('프로필 저장 오류:', error);
        return { ok: false, error: error.message || '프로필 저장 중 문제가 발생했습니다.' };
    }

    return { ok: true, data: Array.isArray(data) ? data[0] : data };
}

// ==========================================================================
// 프로필 사진 (avatar)
// - main-logic.js(채팅 스트림)/profile-widget.js(프로필 박스)에서 공통으로
//   DEFAULT_AVATAR_SRC를 사용하므로, 여기(가장 먼저 로드되는 파일) 한 곳에만 정의함
// - 실제 프로젝트의 기본(익명) 아바타 이미지 경로에 맞게 아래 값만 바꿔주면 됨
// ==========================================================================
const DEFAULT_AVATAR_SRC = '../icon/default-avatar.png';

const AVATAR_BUCKET = 'avatars';
const AVATAR_MAX_DIMENSION = 512; // 정사각형 한 변 기준 최대 픽셀
const AVATAR_JPEG_QUALITY = 0.85;
const AVATAR_MAX_SIZE = 5 * 1024 * 1024; // 압축 전 원본 업로드 상한 (5MB)

// 이미지를 정중앙 기준 정사각형으로 크롭한 뒤 리사이즈 + JPEG 압축
function compressAvatarImage(file) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        const objectUrl = URL.createObjectURL(file);

        img.onload = () => {
            URL.revokeObjectURL(objectUrl);

            const side = Math.min(img.width, img.height);
            const sx = (img.width - side) / 2;
            const sy = (img.height - side) / 2;
            const outSize = Math.min(side, AVATAR_MAX_DIMENSION);

            const canvas = document.createElement('canvas');
            canvas.width = outSize;
            canvas.height = outSize;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, sx, sy, side, side, 0, 0, outSize, outSize);

            canvas.toBlob(
                (blob) => {
                    if (!blob) {
                        reject(new Error('이미지 처리에 실패했습니다.'));
                        return;
                    }
                    resolve(blob);
                },
                'image/jpeg',
                AVATAR_JPEG_QUALITY
            );
        };

        img.onerror = () => {
            URL.revokeObjectURL(objectUrl);
            reject(new Error('이미지를 불러올 수 없습니다.'));
        };

        img.src = objectUrl;
    });
}

// 프로필 사진 업로드 + 저장을 한번에 처리함.
// - 경로는 항상 "유저ID/avatar.jpg" 고정 (upsert) -> 예전 사진을 계속 안 남기고 덮어씀
// - 경로가 고정이라 재업로드해도 URL 문자열이 그대로라 브라우저/CDN 캐시에 옛날 사진이 남을 수 있음.
//   그래서 저장되는 URL 뒤에 매번 새 ?v=타임스탬프를 붙여서 DB(profiles.avatar_url)에 저장하고,
//   이 값이 그대로 채팅 메시지 등 다른 곳에도 쓰이게 됨
// 반환값: { ok: true, avatarUrl } | { ok: false, error }
async function uploadMyAvatar(file) {
    if (!isLoggedIn()) {
        return { ok: false, error: '로그인이 필요합니다.' };
    }

    if (!file.type || !file.type.startsWith('image/')) {
        return { ok: false, error: '이미지 파일만 업로드할 수 있습니다.' };
    }

    if (file.size > AVATAR_MAX_SIZE) {
        return { ok: false, error: '이미지 용량은 5MB를 넘을 수 없습니다.' };
    }

    let blob;
    try {
        blob = await compressAvatarImage(file);
    } catch (err) {
        console.error('프로필 사진 처리 오류:', err);
        return { ok: false, error: '이미지 처리 중 문제가 발생했습니다.' };
    }

    const uid = cachedSession.user.id;
    const path = `${uid}/avatar.jpg`;

    const { error: uploadError } = await supabaseClient
        .storage
        .from(AVATAR_BUCKET)
        .upload(path, blob, {
            cacheControl: '31536000',
            upsert: true,
            contentType: 'image/jpeg'
        });

    if (uploadError) {
        console.error('프로필 사진 업로드 오류:', uploadError);
        return { ok: false, error: '이미지 업로드에 실패했습니다. 잠시 후 다시 시도해주세요.' };
    }

    const { data: publicUrlData } = supabaseClient
        .storage
        .from(AVATAR_BUCKET)
        .getPublicUrl(path);

    if (!publicUrlData?.publicUrl) {
        return { ok: false, error: '이미지 URL을 가져오지 못했습니다.' };
    }

    const versionedUrl = `${publicUrlData.publicUrl}?v=${Date.now()}`;

    const { data: rpcData, error: rpcError } = await supabaseClient.rpc('update_profile_avatar', {
        p_avatar_url: versionedUrl
    });

    if (rpcError) {
        console.error('프로필 사진 저장 오류:', rpcError);
        return { ok: false, error: '이미지 저장 중 문제가 발생했습니다.' };
    }

    const saved = Array.isArray(rpcData) ? rpcData[0] : rpcData;
    return { ok: true, avatarUrl: saved?.avatar_url || versionedUrl };
}

// 최초 로드 시 현재 세션 확인
// ⚠️ 이 안에서 어떤 이유로든(네트워크 오류, RLS 오류 등) 예외가 던져지면
//    아래 classList.remove('auth-pending')가 실행되지 않아서
//    로그인 버튼/프로필 박스가 "영구히" 안 보이게 됨.
//    그래서 try/catch/finally로 감싸서, 무슨 일이 있어도 최소한 화면엔 뭔가 뜨도록 보장함.
supabaseClient.auth.getSession().then(async ({ data, error }) => {
    if (error) {
        console.error('세션 조회 오류:', error);
    }

    try {
        await updateCachedSender(data?.session ?? null);
        renderAuthZone(data?.session ?? null);
        if (typeof refreshProfileBox === 'function') await refreshProfileBox();
    } catch (err) {
        console.error('초기 인증 상태 처리 중 오류:', err);
        // 에러가 나도 최소한 로그아웃 상태 UI라도 보여줌 (완전히 빈 화면보단 나음)
        try { renderAuthZone(null); } catch (_) {}
    } finally {
        // 성공하든 실패하든 반드시 여기서 화면에 보여줌
        document.getElementById('navbar-auth-zone')?.classList.remove('auth-pending');
        document.getElementById('profile-box')?.classList.remove('auth-pending');
    }
}).catch((err) => {
    // getSession() 자체가 reject된 경우(극히 드물지만)까지 대비
    console.error('세션 확인 중 치명적 오류:', err);
    document.getElementById('navbar-auth-zone')?.classList.remove('auth-pending');
    document.getElementById('profile-box')?.classList.remove('auth-pending');
});

supabaseClient.auth.onAuthStateChange(async (_event, session) => {
    try {
        await updateCachedSender(session);
        renderAuthZone(session);
        if (typeof refreshProfileBox === 'function') await refreshProfileBox();
    } catch (err) {
        console.error('인증 상태 변경 처리 중 오류:', err);
    } finally {
        // 로그인/로그아웃 시 다른 스크립트(예: shop-logic.js)가 자기 화면을 다시 그릴 수 있도록 알림
        window.dispatchEvent(new CustomEvent('undergarden:auth-changed', { detail: { session } }));
    }
});

// ==========================================================================
// 채팅 채널(방) 목록 / 개설 / 비밀번호 확인
//
// 아래 함수들이 실제로 동작하려면 supabase 프로젝트에
// chat_rooms / chat_messages 테이블과 create_chat_room / verify_room_password
// RPC 함수가 먼저 만들어져 있어야 합니다. (별첨한 setup.sql 참고)
//
// 비밀번호는 절대 프론트에서 비교하지 않고, 그대로 supabase RPC로 넘겨서
// DB 안에서(pgcrypto의 crypt/gen_salt) 해싱 및 비교가 이뤄집니다.
// ==========================================================================

// 방 목록 조회 (password_hash 컬럼은 select 하지 않으므로 클라이언트로 절대 내려오지 않음)
async function fetchChatRooms() {
    const { data, error } = await supabaseClient
        .from('chat_rooms')
        .select('id, title, region, max_count, current_count, host_name, age_limit, host_gender, has_password')
        .order('id', { ascending: true });

    if (error) {
        console.error('채널 목록 조회 오류:', error);
        return [];
    }
    return data;
}

// 방 개설 - 비밀번호는 평문 그대로 RPC로 전달, 해싱/저장은 DB 함수 안에서 처리
async function createRoomRemote(title, maxCount, password) {
    const { data, error } = await supabaseClient.rpc('create_chat_room', {
        p_title: title,
        p_max_count: maxCount,
        p_password: password // 비밀번호를 안 걸 경우 null
    });

    if (error) {
        console.error('방 개설 오류:', error);
        return { error: error.message || '방 개설 중 문제가 발생했습니다.' };
    }

    return { data: Array.isArray(data) ? data[0] : data };
}

// 비밀번호 검증 - DB에 저장된 해시와 RPC 안에서 crypt()로 비교
// 반환값: { ok: true } | { ok: false, reason: 'wrong_password' | 'room_gone' }
async function verifyRoomPassword(roomId, password) {
    const { data, error } = await supabaseClient.rpc('verify_room_password', {
        p_room_id: roomId,
        p_password: password
    });

    if (error) {
        console.error('비밀번호 확인 오류:', error);
        // 새로고침 안 한 유저가 이미 삭제된 방에 비밀번호를 입력하려는 경우를 구분
        if (
            error.message && (
                error.message.includes('존재하지') ||
                error.message.includes('찾을 수 없') ||
                error.message.includes('not found') ||
                error.code === 'PGRST116'
            )
        ) {
            return { ok: false, reason: 'room_gone' };
        }
        return { ok: false, reason: 'wrong_password' };
    }

    return data === true ? { ok: true } : { ok: false, reason: 'wrong_password' };
}

// ==========================================================================
// 방 입장 / 퇴장 (인원수 +1 / -1, 꽉 찬 방 입장 차단, 0명이 되면 방 자동 삭제)
//
// 카운트 증감과 정원 체크는 반드시 서버(RPC, join_chat_room / leave_chat_room)에서
// 처리되어야 동시 입장 등으로 인한 race condition/부정 조작을 막을 수 있음.
// (별첨한 room-join-leave.sql 참고)
// ==========================================================================

// 방 입장 시도 - 로그인 필수, 이미 꽉 찬 방이면 RPC가 에러를 던짐
// 반환값: { ok: true } 또는 { ok: false, reason: 'not_logged_in' | 'room_full' | 'error' }
async function joinChatRoom(roomId) {
    if (!isLoggedIn()) {
        return { ok: false, reason: 'not_logged_in' };
    }

    const { data, error } = await supabaseClient.rpc('join_chat_room', {
        p_room_id: roomId
    });

    if (error) {
        console.error('방 입장 오류:', error);
        if (error.message && error.message.includes('PROFILE_INCOMPLETE')) {
            return { ok: false, reason: 'profile_incomplete' };
        }
        if (error.message && error.message.includes('가득')) {
            return { ok: false, reason: 'room_full' };
        }
        // 같은 방에 동일 닉네임으로 이미 접속 중인 사용자가 있는 경우 (join_chat_room RPC에서 차단)
        if (error.message && error.message.includes('이미 같은 닉네임으로 접속 중')) {
            return { ok: false, reason: 'duplicate_nickname' };
        }
        // 새로고침을 안 한 유저가 이미 삭제된 방(캐시에는 남아있는 방)에 들어가려 할 때
        // RPC(join_chat_room)가 "방을 찾을 수 없음" 계열의 오류를 던지는 경우를 구분
        if (
            error.message && (
                error.message.includes('존재하지') ||
                error.message.includes('찾을 수 없') ||
                error.message.includes('not found') ||
                error.code === 'PGRST116'
            )
        ) {
            return { ok: false, reason: 'room_gone' };
        }
        return { ok: false, reason: 'error' };
    }

    return { ok: true, data: Array.isArray(data) ? data[0] : data };
}

// 방 퇴장 - 인원수 -1, 0이 되면 서버(RPC) 쪽에서 방을 자동 삭제
async function leaveChatRoom(roomId) {
    if (!isLoggedIn()) return;

    const { error } = await supabaseClient.rpc('leave_chat_room', {
        p_room_id: roomId
    });

    if (error) {
        console.error('방 퇴장 처리 오류:', error);
    }
}

// ==========================================================================
// 채팅방 메시지 (실시간, chat_messages 테이블 + Supabase Realtime)
// ==========================================================================
let currentRoomChannel = null;

// 특정 방의 기존 메시지 이력 조회
// [변경] 전체 이력을 다 가져오지 않고, RPC(get_room_messages_since_join)를 통해
// "내가 이 방에 입장한 시각(chat_room_participants.joined_at) 이후" 메시지만 가져옴.
// -> 내가 들어오기 전에 오간 대화는 안 보이게 됨.
// 반드시 recordRoomPresence(roomId)가 이 함수보다 먼저 호출되어 있어야
// joined_at이 이미 기록된 상태로 정확히 필터링됨 (main-logic.js의 openRoomDirectly 참고)
async function fetchRoomMessages(roomId) {
    const { data, error } = await supabaseClient
        .rpc('get_room_messages_since_join', { p_room_id: roomId });

    if (error) {
        console.error('메시지 조회 오류:', error);
        return [];
    }
    return data;
}

// 메시지 전송 (DB에 insert만 하고, 화면 반영은 realtime 구독 콜백에서 처리)
// sender_id / sender_name은 더 이상 클라이언트가 지정하지 않음.
// DB 트리거(chat_messages_set_sender)가 auth.uid() / 계정 메타데이터로 강제 세팅하므로
// 클라이언트가 다른 사람인 척 값을 위조해서 보내는 것이 불가능해짐.
async function sendRoomMessageRemote(roomId, message, messageType = null) {
    if (!isLoggedIn()) {
        console.error('메시지 전송 오류: 로그인이 필요합니다.');
        return null;
    }

    const payload = {
        room_id: roomId,
        message: message,
        // RLS 정책(chat_messages_auth_insert)이 message_type을 'user'/'image'로만
        // 허용하므로, 컬럼 기본값에 기대지 않고 항상 명시적으로 채워서 보냄
        message_type: messageType || 'user'
    };

    const { data, error } = await supabaseClient
        .from('chat_messages')
        .insert(payload)
        .select('id, room_id, sender_id, sender_name, avatar_url, message, message_type, created_at')
        .single();

    if (error) {
        console.error('메시지 전송 오류:', error);
        return null;
    }
    return data;
}

// [변경] 채팅방 이미지는 imgbb(Cloudflare Function 경유) 대신 Supabase Storage에 직접 업로드.
// - imgbb는 서버(Worker)에서 대신 요청을 보내다 보니 공유 IP 트래픽 때문에 가끔
//   "You have been forbidden to use this website" 로 막히는 문제가 있었음.
// - 채팅방은 전송 빈도가 높아 이 영향을 가장 크게 받으므로, 여기만 먼저 Storage로 분리했었음.
//   (이후 온로그/게시판도 동일하게 Storage로 전환함 - 아래 uploadPostImageToStorage 참고)
//
// 버킷: 'chat-images' (Supabase 대시보드 > Storage 에서 미리 만들어두고 public 으로 설정 필요.
// RLS 정책 예시는 이 함수 아래 주석 참고)
//
// [경로 설계] "방ID/유저ID-고유값.확장자" 형태로 저장함 (예전엔 유저ID/파일명 이었음).
// 방을 통째로 지울 때 "방ID/" 프리픽스로 한 번에 목록 조회 + 삭제할 수 있게 하기 위함.
// (실제 방 삭제 시점의 정리 로직은 서버(RPC/트리거)에서 처리 - room-join-leave.sql 쪽 확인 필요)
const CHAT_IMAGE_BUCKET = 'chat-images';

// 채팅 이미지는 원본 화질이 필요 없으므로, 업로드 전에 브라우저에서 리사이즈+압축함.
// 대역폭/저장용량을 크게 아낄 수 있음 (예: 5MB 원본 -> 보통 100~300KB 로 축소됨).
// 필요하면 이 두 값만 바꿔서 화질/용량 트레이드오프를 조절할 수 있음.
const CHAT_IMAGE_MAX_DIMENSION = 1600; // 가로/세로 중 긴 쪽 기준 최대 픽셀
const CHAT_IMAGE_JPEG_QUALITY = 0.82;  // 0~1, 낮을수록 용량 작아지고 화질 낮아짐

// 이미지 파일을 캔버스에 그려서 리사이즈 + JPEG 압축한 Blob으로 변환.
// GIF(움짤)는 리사이즈하면 애니메이션이 깨지므로 원본 그대로 통과시킴.
function compressChatImage(file) {
    return new Promise((resolve, reject) => {
        if (file.type === 'image/gif') {
            resolve(file);
            return;
        }

        const img = new Image();
        const objectUrl = URL.createObjectURL(file);

        img.onload = () => {
            URL.revokeObjectURL(objectUrl);

            let { width, height } = img;
            if (width > CHAT_IMAGE_MAX_DIMENSION || height > CHAT_IMAGE_MAX_DIMENSION) {
                if (width >= height) {
                    height = Math.round(height * (CHAT_IMAGE_MAX_DIMENSION / width));
                    width = CHAT_IMAGE_MAX_DIMENSION;
                } else {
                    width = Math.round(width * (CHAT_IMAGE_MAX_DIMENSION / height));
                    height = CHAT_IMAGE_MAX_DIMENSION;
                }
            }

            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, width, height);

            canvas.toBlob(
                (blob) => {
                    if (!blob) {
                        // 압축 실패 시 원본이라도 올리게 fallback
                        resolve(file);
                        return;
                    }
                    resolve(blob);
                },
                'image/jpeg',
                CHAT_IMAGE_JPEG_QUALITY
            );
        };

        img.onerror = () => {
            URL.revokeObjectURL(objectUrl);
            // 압축 단계에서 못 읽으면 원본이라도 올리게 fallback (형식 문제일 수 있으므로)
            resolve(file);
        };

        img.src = objectUrl;
    });
}

// folderKey: 스토리지 안에서 쓸 폴더명. chat_rooms와 random_chat_rooms는 서로 다른
// 테이블이라 id가 겹칠 수 있으므로("일반 채팅방 5번" vs "랜덤 채팅방 5번"), 호출하는 쪽에서
// 'room-5', 'random-5' 처럼 구분되는 값을 만들어서 넘겨줘야 함 (아래 sendRoomImageMessage /
// sendRandomImageMessage 참고).
async function uploadChatImageToStorage(folderKey, file) {
    if (!isLoggedIn()) {
        throw new Error('로그인이 필요합니다.');
    }

    const MAX_SIZE = 8 * 1024 * 1024; // 8MB - 원본 기준 상한 (압축은 이후 단계에서 함)
    if (file.size > MAX_SIZE) {
        throw new Error('이미지 용량은 8MB를 넘을 수 없습니다.');
    }

    const isGif = file.type === 'image/gif';
    const uploadBlob = await compressChatImage(file);
    const ext = isGif ? 'gif' : 'jpg';
    const contentType = isGif ? 'image/gif' : 'image/jpeg';

    // 파일명 충돌 방지: 폴더키/유저ID-시간+랜덤값.확장자
    const uid = cachedSession.user.id;
    const uniquePart = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const path = `${folderKey}/${uid}-${uniquePart}.${ext}`;

    const { error: uploadError } = await supabaseClient
        .storage
        .from(CHAT_IMAGE_BUCKET)
        .upload(path, uploadBlob, {
            cacheControl: '3600',
            upsert: false,
            contentType
        });

    if (uploadError) {
        console.error('채팅 이미지 업로드 오류:', uploadError);
        throw new Error('이미지 업로드에 실패했습니다. 잠시 후 다시 시도해주세요.');
    }

    const { data: publicUrlData } = supabaseClient
        .storage
        .from(CHAT_IMAGE_BUCKET)
        .getPublicUrl(path);

    if (!publicUrlData?.publicUrl) {
        throw new Error('이미지 URL을 가져오지 못했습니다.');
    }

    return publicUrlData.publicUrl;
}

// [변경] 채팅방 이미지 전송 - 더 이상 uploadLogImage()(imgbb)를 쓰지 않고
// uploadChatImageToStorage()(Supabase Storage)를 사용함.
// 업로드된 이미지 URL을 message 컬럼에 그대로 넣고, message_type='image'로 표시해서
// 클라이언트가 텍스트 대신 <img>로 렌더링하게 함.
async function sendRoomImageMessage(roomId, file) {
    const imageUrl = await uploadChatImageToStorage(`room-${roomId}`, file); // 실패 시 여기서 예외를 던짐 (호출부에서 try/catch)
    return sendRoomMessageRemote(roomId, imageUrl, 'image');
}

// [추가] 랜덤 채팅(매칭방) 이미지 전송 - 채팅 채널과 동일하게 Supabase Storage 사용.
// random_chat_messages 테이블에도 message_type='image' 로 저장해서
// rand_chat-logic.js의 appendMessageBubble이 <img>로 렌더링하게 함.
async function sendRandomImageMessage(roomId, file) {
    const imageUrl = await uploadChatImageToStorage(`random-${roomId}`, file); // 실패 시 여기서 예외를 던짐 (호출부에서 try/catch)
    return sendRandomMessageRemote(roomId, imageUrl, 'image');
}

// 특정 방의 새 메시지를 실시간으로 구독 (INSERT 이벤트만 감지)
function subscribeToRoomMessages(roomId, onNewMessage) {
    unsubscribeFromRoomMessages();

    currentRoomChannel = supabaseClient
        .channel(`room-messages-${roomId}`)
        .on(
            'postgres_changes',
            {
                event: 'INSERT',
                schema: 'public',
                table: 'chat_messages',
                filter: `room_id=eq.${roomId}`
            },
            (payload) => {
                onNewMessage(payload.new);
            }
        )
        .subscribe();
}

let currentRoomParticipantsChannel = null;

// 특정 방의 참가자 입장/퇴장을 실시간으로 구독 (INSERT=입장, DELETE=퇴장/강퇴)
// last_seen_at 갱신(UPDATE)은 일부러 구독하지 않음 - 20초 heartbeat마다
// 전원한테 UPDATE 이벤트가 튀어서 리스트를 불필요하게 계속 다시 그리게 되기 때문
function subscribeToRoomParticipants(roomId, onParticipantsChanged) {
    unsubscribeFromRoomParticipants();

    currentRoomParticipantsChannel = supabaseClient
        .channel(`room-participants-${roomId}`)
        .on(
            'postgres_changes',
            {
                event: 'INSERT',
                schema: 'public',
                table: 'chat_room_participants',
                filter: `room_id=eq.${roomId}`
            },
            () => onParticipantsChanged()
        )
        .on(
            'postgres_changes',
            {
                event: 'DELETE',
                schema: 'public',
                table: 'chat_room_participants',
                filter: `room_id=eq.${roomId}`
            },
            () => onParticipantsChanged()
        )
        .subscribe();
}

// 방을 나가거나 다른 방으로 이동할 때 기존 구독 해제 (중복 구독 방지)
function unsubscribeFromRoomParticipants() {
    if (currentRoomParticipantsChannel) {
        supabaseClient.removeChannel(currentRoomParticipantsChannel);
        currentRoomParticipantsChannel = null;
    }
}

// 방을 나가거나 다른 방으로 이동할 때 기존 구독 해제 (중복 구독 방지)
function unsubscribeFromRoomMessages() {
    if (currentRoomChannel) {
        supabaseClient.removeChannel(currentRoomChannel);
        currentRoomChannel = null;
    }
}

// 브라우저 종료/새로고침 시에도 살아남는 "긴급 퇴장" 요청
// keepalive:true 로 보내면 페이지가 언로드되는 중에도 요청이 전송됨
function leaveChatRoomBeacon(roomId) {
    if (!roomId || !cachedSession?.access_token) return;

    const url = `${SUPABASE_URL}/rest/v1/rpc/leave_chat_room`;

    fetch(url, {
        method: 'POST',
        keepalive: true,
        headers: {
            'Content-Type': 'application/json',
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': `Bearer ${cachedSession.access_token}`
        },
        body: JSON.stringify({ p_room_id: roomId })
    }).catch(() => {}); // 페이지 종료 중이라 응답을 못 받아도 무시
}

async function heartbeatRoom(roomId) {
    if (!isLoggedIn() || !roomId) return;
    const { error } = await supabaseClient.rpc('heartbeat_room', { p_room_id: roomId });
    if (error) console.error('하트비트 오류:', error);
}

// ==========================================================================
// 랜덤 채팅 큐 / 매칭
//
// 실제 매칭(중복 매칭 방지)은 반드시 서버 RPC(join_random_queue) 안에서
// SELECT ... FOR UPDATE SKIP LOCKED 로 원자적으로 처리됩니다.
// (별첨한 random-chat-schema.sql 참고. 프론트는 절대 "누구를 매칭할지" 판단하지 않음)
// ==========================================================================

let randomQueueChannel = null;   // 대기 중일 때: 매칭됨을 감지하기 위한 구독
let randomRoomChannel = null;    // 매칭방 입장 후: 새 메시지 실시간 구독
let randomRoomStatusChannel = null; // 매칭방 입장 후: 상대방 퇴장 감지 구독

// 큐 참가 시도. 대기 중이던 상대가 있으면 그 자리에서 바로 매칭되어 방 정보를 반환하고,
// 없으면 내가 대기열에 등록됨(matched: false).
async function joinRandomQueue() {
    if (!isLoggedIn()) {
        return { ok: false, reason: 'not_logged_in' };
    }

    const { data, error } = await supabaseClient.rpc('join_random_queue');

    if (error) {
        console.error('랜덤 매칭 큐 참가 오류:', error);
        return { ok: false, reason: 'error' };
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (row && row.matched) {
        return { ok: true, matched: true, roomId: row.room_id, partnerName: row.partner_name };
    }
    return { ok: true, matched: false };
}

// 대기 중 취소 (이미 매칭된 뒤라면 서버가 아무것도 지우지 않으므로 안전)
async function leaveRandomQueue() {
    if (!isLoggedIn()) return;
    const { error } = await supabaseClient.rpc('leave_random_queue');
    if (error) console.error('랜덤 매칭 취소 오류:', error);
}

// 대기 중이던 나의 큐 행이 'matched'로 바뀌는 순간(=상대방이 나를 매칭)을 실시간 구독
// onMatched(roomId) 콜백이 호출됨
function subscribeToRandomQueue(onMatched) {
    unsubscribeFromRandomQueue();

    if (!cachedSenderId) return;

    randomQueueChannel = supabaseClient
        .channel(`random-queue-${cachedSenderId}`)
        .on(
            'postgres_changes',
            {
                event: 'UPDATE',
                schema: 'public',
                table: 'random_chat_queue',
                filter: `user_id=eq.${cachedSenderId}`
            },
            async (payload) => {
                if (payload.new && payload.new.status === 'matched' && payload.new.matched_room_id) {
                    // 매칭방 id를 확인했으니 내 큐 행은 정리(consume)
                    await supabaseClient.rpc('consume_matched_queue');
                    onMatched(payload.new.matched_room_id);
                }
            }
        )
        .subscribe();
}

function unsubscribeFromRandomQueue() {
    if (randomQueueChannel) {
        supabaseClient.removeChannel(randomQueueChannel);
        randomQueueChannel = null;
    }
}

// 매칭방 기존 메시지 이력 조회
async function fetchRandomRoomMessages(roomId) {
    const { data, error } = await supabaseClient
        .from('random_chat_messages')
        .select('id, room_id, sender_id, sender_name, avatar_url, message, message_type, created_at')
        .eq('room_id', roomId)
        .order('created_at', { ascending: true })
        .limit(200);

    if (error) {
        console.error('랜덤 채팅 메시지 조회 오류:', error);
        return [];
    }
    return data;
}

// 매칭방 메시지 전송
// [변경] messageType 파라미터 추가 - 이미지 전송(sendRandomImageMessage)에서 'image'로 넘김
async function sendRandomMessageRemote(roomId, message, messageType) {
    if (!isLoggedIn()) return { ok: false, reason: 'not_logged_in' };

    // random_chat_messages 정책은 message_type을 'text'/'image'로만 허용함
    // (chat_messages 테이블의 'user'/'image'와 값이 다르므로 혼동 주의)
    const payload = { room_id: roomId, message: message, message_type: messageType || 'text' };

    const { data, error } = await supabaseClient
        .from('random_chat_messages')
        .insert(payload)
        .select('id, room_id, sender_id, sender_name, avatar_url, message, message_type, created_at')
        .single();

    if (error) {
        console.error('랜덤 채팅 메시지 전송 오류:', error);
        if (error.message && error.message.includes('ROOM_ENDED')) {
            return { ok: false, reason: 'room_gone' };
        }
        return { ok: false, reason: 'unknown' };
    }
    return { ok: true, data };
}

// 매칭방 새 메시지 실시간 구독
function subscribeToRandomRoomMessages(roomId, onNewMessage) {
    unsubscribeFromRandomRoomMessages();

    randomRoomChannel = supabaseClient
        .channel(`random-room-messages-${roomId}`)
        .on(
            'postgres_changes',
            {
                event: 'INSERT',
                schema: 'public',
                table: 'random_chat_messages',
                filter: `room_id=eq.${roomId}`
            },
            (payload) => onNewMessage(payload.new)
        )
        .subscribe();
}

function unsubscribeFromRandomRoomMessages() {
    if (randomRoomChannel) {
        supabaseClient.removeChannel(randomRoomChannel);
        randomRoomChannel = null;
    }
}

// 상대방이 "연결 끊기"를 눌러 방을 종료하는 순간을 실시간 감지
// [변경] 방을 종료할 때 더 이상 ended_at만 채우고 남겨두지 않고 행 자체를 DELETE하므로,
// UPDATE 대신 DELETE 이벤트를 구독함. 나가는 쪽은 leaveRandomRoom() 호출 전에
// 이미 unsubscribeFromRandomRoomStatus()로 구독을 끊은 뒤라 자기 자신에게는 이 이벤트가 오지 않음
// (exitRandomChat 참고) - 그래서 예전처럼 ended_by로 자기 자신을 걸러낼 필요가 없어짐.
function subscribeToRandomRoomStatus(roomId, onEnded) {
    unsubscribeFromRandomRoomStatus();

    randomRoomStatusChannel = supabaseClient
        .channel(`random-room-status-${roomId}`)
        .on(
            'postgres_changes',
            {
                event: 'DELETE',
                schema: 'public',
                table: 'random_chat_rooms',
                filter: `id=eq.${roomId}`
            },
            () => {
                onEnded();
            }
        )
        .subscribe();
}

function unsubscribeFromRandomRoomStatus() {
    if (randomRoomStatusChannel) {
        supabaseClient.removeChannel(randomRoomStatusChannel);
        randomRoomStatusChannel = null;
    }
}

// 매칭방 나가기 - 이제 ended_at만 채우는 게 아니라 random_chat_rooms 행 자체를 DELETE함
// (random_chat_messages는 FK ON DELETE CASCADE로 자동 삭제됨)
async function leaveRandomRoom(roomId) {
    if (!isLoggedIn() || !roomId) return;
    const { error } = await supabaseClient.rpc('leave_random_room', { p_room_id: roomId });
    if (error) console.error('랜덤 채팅방 나가기 오류:', error);
}

// 페이지 종료/새로고침 시에도 살아남는 긴급 대기열 이탈 + 방 나가기
function leaveRandomQueueBeacon() {
    if (!cachedSession?.access_token) return;
    const url = `${SUPABASE_URL}/rest/v1/rpc/leave_random_queue`;
    fetch(url, {
        method: 'POST',
        keepalive: true,
        headers: {
            'Content-Type': 'application/json',
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': `Bearer ${cachedSession.access_token}`
        },
        body: '{}'
    }).catch(() => {});
}

function leaveRandomRoomBeacon(roomId) {
    if (!roomId || !cachedSession?.access_token) return;
    const url = `${SUPABASE_URL}/rest/v1/rpc/leave_random_room`;
    fetch(url, {
        method: 'POST',
        keepalive: true,
        headers: {
            'Content-Type': 'application/json',
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': `Bearer ${cachedSession.access_token}`
        },
        body: JSON.stringify({ p_room_id: roomId })
    }).catch(() => {});
}

// ==========================================================================
// 온로그 (On-Log)
//
// - 목록 조회는 RLS로 누구나 select 가능하게 열려있어서 직접 select
// - 작성(insert)은 클라이언트가 author/age/gender를 조작할 수 없도록
//   반드시 create_log RPC(SECURITY DEFINER)를 통해서만 이루어짐
// - [변경] 이미지 업로드는 더 이상 imgbb(프록시)를 쓰지 않고, 채팅 이미지와 동일하게
//   Supabase Storage에 직접 업로드함 (아래 uploadPostImageToStorage 참고).
// ==========================================================================

// 온로그 피드 목록 조회 (커서 기반 페이지네이션)
// beforeTimestamp를 넘기면 그 시각 "이전"에 작성된 글부터 limit개 조회.
// (매번 전체를 다시 가져오지 않고, 마지막으로 받은 글의 created_at을 커서로 써서
//  다음 페이지를 이어서 가져오는 방식 - offset 방식보다 데이터 늘어나도 가벼움)
async function fetchOnLogs(beforeTimestamp = null, limit = 20) {
    let query = supabaseClient
        .from('logs')
        .select('id, author, age, gender, content, image_url, created_at')
        .order('created_at', { ascending: false })
        .limit(limit);

    if (beforeTimestamp) {
        query = query.lt('created_at', beforeTimestamp);
    }

    const { data, error } = await query;

    if (error) {
        console.error('온로그 목록 조회 오류:', error);
        return [];
    }
    return data;
}

// 온로그 글 작성 (author/age/gender는 서버 RPC 안에서 profiles 기준으로 채워짐)
async function createOnLogRemote(content, imageUrl) {
    const { data, error } = await supabaseClient.rpc('create_log', {
        p_content: content,
        p_image_url: imageUrl || null
    });

    if (error) {
        console.error('온로그 작성 오류:', error);
        return { error: error.message || '글 등록 중 문제가 발생했습니다.' };
    }

    return { data: Array.isArray(data) ? data[0] : data };
}

// [변경] 온로그 / 게시판 이미지도 채팅 이미지와 동일하게 Supabase Storage에 직접 업로드.
// 버킷: 'post-images' (Supabase 대시보드 > Storage 에서 미리 만들어두고 public으로 설정 필요.
// 정책은 chat-images와 동일하게: 로그인 유저는 insert 가능, 전체 공개 select 가능하도록 설정.
//
// 예시 RLS 정책 (Storage > post-images 버킷에 적용):
//   -- 업로드(insert): 로그인한 유저만
//   create policy "post-images insert (authenticated)"
//     on storage.objects for insert to authenticated
//     with check (bucket_id = 'post-images');
//
//   -- 조회(select): 누구나 (공개 게시물이므로)
//   create policy "post-images select (public)"
//     on storage.objects for select to public
//     using (bucket_id = 'post-images');
const POST_IMAGE_BUCKET = 'post-images';

// 온로그/게시판 이미지는 채팅보다 크게 볼 일이 있어 압축 기준을 조금 더 여유있게 잡음.
const POST_IMAGE_MAX_DIMENSION = 2000; // 가로/세로 중 긴 쪽 기준 최대 픽셀
const POST_IMAGE_JPEG_QUALITY = 0.85;  // 0~1, 낮을수록 용량 작아지고 화질 낮아짐

// 이미지 파일을 캔버스에 그려서 리사이즈 + JPEG 압축한 Blob으로 변환.
// (compressChatImage와 동일한 로직이지만, 온로그/게시판 전용 크기·화질 기준을 씀)
// GIF(움짤)는 리사이즈하면 애니메이션이 깨지므로 원본 그대로 통과시킴.
function compressPostImage(file) {
    return new Promise((resolve, reject) => {
        if (file.type === 'image/gif') {
            resolve(file);
            return;
        }

        const img = new Image();
        const objectUrl = URL.createObjectURL(file);

        img.onload = () => {
            URL.revokeObjectURL(objectUrl);

            let { width, height } = img;
            if (width > POST_IMAGE_MAX_DIMENSION || height > POST_IMAGE_MAX_DIMENSION) {
                if (width >= height) {
                    height = Math.round(height * (POST_IMAGE_MAX_DIMENSION / width));
                    width = POST_IMAGE_MAX_DIMENSION;
                } else {
                    width = Math.round(width * (POST_IMAGE_MAX_DIMENSION / height));
                    height = POST_IMAGE_MAX_DIMENSION;
                }
            }

            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, width, height);

            canvas.toBlob(
                (blob) => {
                    if (!blob) {
                        // 압축 실패 시 원본이라도 올리게 fallback
                        resolve(file);
                        return;
                    }
                    resolve(blob);
                },
                'image/jpeg',
                POST_IMAGE_JPEG_QUALITY
            );
        };

        img.onerror = () => {
            URL.revokeObjectURL(objectUrl);
            // 압축 단계에서 못 읽으면 원본이라도 올리게 fallback (형식 문제일 수 있으므로)
            resolve(file);
        };

        img.src = objectUrl;
    });
}

// folderKey: 스토리지 안에서 쓸 폴더명 ('onlog' 또는 'board').
// uploadLogImage / uploadBoardImage가 각각의 folderKey로 이 함수를 호출함.
async function uploadPostImageToStorage(folderKey, file) {
    if (!isLoggedIn()) {
        throw new Error('로그인이 필요합니다.');
    }

    const MAX_SIZE = 8 * 1024 * 1024; // 8MB - 원본 기준 상한 (압축은 이후 단계에서 함)
    if (file.size > MAX_SIZE) {
        throw new Error('이미지 용량은 8MB를 넘을 수 없습니다.');
    }

    const isGif = file.type === 'image/gif';
    const uploadBlob = await compressPostImage(file);
    const ext = isGif ? 'gif' : 'jpg';
    const contentType = isGif ? 'image/gif' : 'image/jpeg';

    // 파일명 충돌 방지: 폴더키/유저ID-시간+랜덤값.확장자
    const uid = cachedSession.user.id;
    const uniquePart = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const path = `${folderKey}/${uid}-${uniquePart}.${ext}`;

    const { error: uploadError } = await supabaseClient
        .storage
        .from(POST_IMAGE_BUCKET)
        .upload(path, uploadBlob, {
            cacheControl: '3600',
            upsert: false,
            contentType
        });

    if (uploadError) {
        console.error('이미지 업로드 오류:', uploadError);
        throw new Error('이미지 업로드에 실패했습니다. 잠시 후 다시 시도해주세요.');
    }

    const { data: publicUrlData } = supabaseClient
        .storage
        .from(POST_IMAGE_BUCKET)
        .getPublicUrl(path);

    if (!publicUrlData?.publicUrl) {
        throw new Error('이미지 URL을 가져오지 못했습니다.');
    }

    return publicUrlData.publicUrl;
}

// 온로그 이미지 업로드 (on_log-logic.js의 submitLog에서 호출) - 시그니처 그대로 유지
async function uploadLogImage(file) {
    return uploadPostImageToStorage('onlog', file);
}

// ==========================================================================
// 게시판 (board_posts / board_comments / board_post_reactions)
//
// - 목록/상세 조회는 RLS로 열려있어 직접 select
// - 작성/수정/삭제/좋아요·싫어요/댓글/조회수는 전부 RPC(SECURITY DEFINER)를
//   통해서만 이뤄짐 -> author_id 위조, 권한 없는 수정/삭제가 불가능해짐
// - [변경] 이미지 업로드는 온로그와 동일한 uploadPostImageToStorage()(Supabase Storage)를
//   'board' 폴더로 구분해서 재사용함 (별첨한 board-schema.sql 먼저 실행 필요)
// ==========================================================================

// 게시글 목록 조회 (커서 기반 페이지네이션, id 내림차순 = 최신글이 위)
async function fetchBoardPosts(page = 1, pageSize = 20) {
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    const { data, error, count } = await supabaseClient
        .from('board_posts')
        .select('id, author_name, title, view_count, like_count, comment_count, created_at', { count: 'exact' })
        .order('id', { ascending: false })
        .range(from, to);

    if (error) {
        console.error('게시글 목록 조회 오류:', error);
        return { posts: [], totalCount: 0 };
    }
    return { posts: data, totalCount: count ?? 0 };
}

// 게시글 상세 조회
async function fetchBoardPostDetail(postId) {
    const { data, error } = await supabaseClient
        .from('board_posts')
        .select('id, author_id, author_name, title, content, image_url, view_count, like_count, dislike_count, comment_count, created_at, updated_at')
        .eq('id', postId)
        .maybeSingle();

    if (error) {
        console.error('게시글 상세 조회 오류:', error);
        return null;
    }
    return data;
}

// 로그인한 내가 이 글에 남긴 반응(좋아요/싫어요) 조회. 없으면 null.
async function fetchMyPostReaction(postId) {
    if (!isLoggedIn()) return null;

    const { data, error } = await supabaseClient
        .from('board_post_reactions')
        .select('reaction_type')
        .eq('post_id', postId)
        .eq('user_id', cachedSession.user.id)
        .maybeSingle();

    if (error) {
        console.error('반응 조회 오류:', error);
        return null;
    }
    return data ? data.reaction_type : null;
}

// 조회수 증가 (RPC 내부에서 로그인 사용자당 1회만 카운트됨)
async function incrementPostView(postId) {
    const { data, error } = await supabaseClient.rpc('increment_post_view', {
        p_post_id: postId
    });

    if (error) {
        console.error('조회수 증가 오류:', error);
        return null;
    }
    return data;
}

// 게시글 작성 (author_name은 RPC 내부에서 profiles 기준으로 채워짐)
async function createBoardPost(title, content, imageUrl) {
    const { data, error } = await supabaseClient.rpc('create_board_post', {
        p_title: title,
        p_content: content,
        p_image_url: imageUrl || null
    });

    if (error) {
        console.error('게시글 작성 오류:', error);
        return { error: error.message || '게시글 작성 중 문제가 발생했습니다.' };
    }
    return { data: Array.isArray(data) ? data[0] : data };
}

// 게시글 수정 (본인 글만 RPC 내부에서 허용됨)
// removeImage: true면 기존 이미지를 지움. newImageUrl이 있으면 새 이미지로 교체.
async function updateBoardPost(postId, title, content, newImageUrl, removeImage) {
    const { data, error } = await supabaseClient.rpc('update_board_post', {
        p_post_id: postId,
        p_title: title,
        p_content: content,
        p_image_url: newImageUrl || null,
        p_remove_image: !!removeImage
    });

    if (error) {
        console.error('게시글 수정 오류:', error);
        return { error: error.message || '게시글 수정 중 문제가 발생했습니다.' };
    }
    return { data: Array.isArray(data) ? data[0] : data };
}

// 게시글 삭제 (본인 글만 RPC 내부에서 허용됨)
async function deleteBoardPost(postId) {
    const { error } = await supabaseClient.rpc('delete_board_post', {
        p_post_id: postId
    });

    if (error) {
        console.error('게시글 삭제 오류:', error);
        return { error: error.message || '게시글 삭제 중 문제가 발생했습니다.' };
    }
    return { ok: true };
}

// 좋아요 / 싫어요 토글 ('like' | 'dislike'). 같은 걸 다시 누르면 취소됨.
async function reactToBoardPost(postId, reactionType) {
    const { data, error } = await supabaseClient.rpc('react_to_post', {
        p_post_id: postId,
        p_reaction: reactionType
    });

    if (error) {
        console.error('좋아요/싫어요 처리 오류:', error);
        return null;
    }
    return Array.isArray(data) ? data[0] : data;
}

// 댓글 목록 조회
// 비밀 댓글은 행 자체는 항상 내려오되, 볼 권한이 없으면 content가 null로 오고
// is_locked가 true로 표시됨 (board-schema-update.sql의 get_board_comments RPC 참고)
async function fetchBoardComments(postId) {
    const { data, error } = await supabaseClient.rpc('get_board_comments', {
        p_post_id: postId
    });

    if (error) {
        console.error('댓글 목록 조회 오류:', error);
        return [];
    }
    return data || [];
}

// 댓글 작성 (author_name은 RPC 내부에서 profiles 기준으로 채워짐, 익명 체크 시 '익명'으로 저장)
async function createBoardComment(postId, content, isSecret, isAnonymous) {
    const { data, error } = await supabaseClient.rpc('create_board_comment', {
        p_post_id: postId,
        p_content: content,
        p_is_secret: !!isSecret,
        p_is_anonymous: !!isAnonymous
    });

    if (error) {
        console.error('댓글 작성 오류:', error);
        return { error: error.message || '댓글 작성 중 문제가 발생했습니다.' };
    }
    return { data: Array.isArray(data) ? data[0] : data };
}

// 댓글 삭제 (본인 댓글만 RPC 내부에서 허용됨)
async function deleteBoardComment(commentId) {
    const { error } = await supabaseClient.rpc('delete_board_comment', {
        p_comment_id: commentId
    });

    if (error) {
        console.error('댓글 삭제 오류:', error);
        return { error: error.message || '댓글 삭제 중 문제가 발생했습니다.' };
    }
    return { ok: true };
}

// 게시글 이미지 업로드 - 온로그와 동일한 로직이지만 'board' 폴더로 구분해서 저장
async function uploadBoardImage(file) {
    return uploadPostImageToStorage('board', file);
}

// ==========================================================================
// 상점 (SHOP) - 젬(gem) 잔액 / 상품 목록 / 구매
//
// - 젬 잔액은 profiles.gems 컬럼에 저장됨 (직접 select만 함, 차감은 절대 클라이언트에서 안 함)
// - 상품 목록(shop_items)은 RLS로 누구나 select 가능
// - 구매(젬 차감 + 인벤토리 지급)는 반드시 purchase_shop_item RPC(SECURITY DEFINER) 안에서
//   원자적으로(트랜잭션) 처리됨 -> 클라이언트가 젬을 위조하거나 중복 구매로 잔액을 음수로
//   만드는 것이 불가능함
// (별첨한 shop-schema.sql 먼저 실행 필요)
// ==========================================================================

// 내 젬 잔액 조회 (아직 profiles 행이 없는 최초 유저는 0으로 취급)
async function fetchMyGems() {
    if (!isLoggedIn()) return 0;

    const { data, error } = await supabaseClient
        .from('profiles')
        .select('gems')
        .eq('user_id', cachedSession.user.id)
        .maybeSingle();

    if (error) {
        console.error('젬 잔액 조회 오류:', error);
        return 0;
    }
    return data?.gems ?? 0;
}

// 판매 중인 상점 아이템 목록 조회
async function fetchShopItems() {
    const { data, error } = await supabaseClient
        .from('shop_items')
        .select('item_key, name, description, price, icon')
        .eq('is_active', true)
        .order('sort_order', { ascending: true });

    if (error) {
        console.error('상점 아이템 목록 조회 오류:', error);
        return [];
    }
    return data;
}

// 내가 보유한 아이템(인벤토리) 목록 조회
async function fetchMyItems() {
    if (!isLoggedIn()) return [];

    const { data, error } = await supabaseClient
        .from('user_items')
        .select('item_key, quantity')
        .eq('user_id', cachedSession.user.id);

    if (error) {
        console.error('내 아이템 조회 오류:', error);
        return [];
    }
    return data;
}

// 아이템 구매 - 젬 차감 + 아이템 지급을 DB(RPC) 트랜잭션 안에서 원자적으로 처리
async function purchaseShopItem(itemKey) {
    if (!isLoggedIn()) {
        return { ok: false, error: '로그인이 필요합니다.' };
    }

    const { data, error } = await supabaseClient.rpc('purchase_shop_item', {
        p_item_key: itemKey
    });

    if (error) {
        console.error('아이템 구매 오류:', error);
        return { ok: false, error: error.message || '구매 중 문제가 발생했습니다.' };
    }

    const row = Array.isArray(data) ? data[0] : data;
    return { ok: true, newGems: row?.new_gems, newQuantity: row?.new_quantity };
}

// ==========================================================================
// 일일 출석체크
// ==========================================================================

// 오늘 날짜(한국시간, YYYY-MM-DD) 문자열
function getTodayKSTString() {
    const now = new Date();
    const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
    return kst.toISOString().slice(0, 10);
}

// 내 출석체크 상태 조회 (오늘 이미 했는지 / 연속 출석일수)
async function fetchMyCheckinStatus() {
    if (!isLoggedIn()) {
        return { streak: 0, checkedToday: false };
    }

    const { data, error } = await supabaseClient
        .from('profiles')
        .select('last_checkin_date, checkin_streak')
        .eq('user_id', cachedSession.user.id)
        .maybeSingle();

    if (error) {
        console.error('출석체크 상태 조회 오류:', error);
        return { streak: 0, checkedToday: false };
    }

    return {
        streak: data?.checkin_streak ?? 0,
        checkedToday: data?.last_checkin_date === getTodayKSTString()
    };
}

// 출석체크 실행 - 하루 1회 제한과 보상 지급은 DB(RPC) 안에서 원자적으로 처리됨
// 결과 메시지도 daily_checkin RPC가 같은 트랜잭션 안에서 직접 만들어 저장함.
async function performDailyCheckin(roomId) {
    if (!isLoggedIn()) {
        return { ok: false, error: '로그인이 필요합니다.' };
    }

    // [수정] roomId가 undefined면 JSON.stringify가 p_room_id 키 자체를 지워버려서
    // (JSON.stringify({p_room_id: undefined}) === "{}") PostgREST가 "파라미터 없는
    // daily_checkin 함수"를 찾다가 못 찾고 404(PGRST202)를 던지는 버그가 있었음.
    // 상점 화면의 출석체크 버튼처럼 특정 방 없이 호출하는 경우를 위해 null로 명시함.
    const { data, error } = await supabaseClient.rpc('daily_checkin', { p_room_id: roomId ?? null });

    if (error) {
        console.error('출석체크 오류:', error);
        return { ok: false, error: error.message || '출석체크 중 문제가 발생했습니다.' };
    }

    const row = Array.isArray(data) ? data[0] : data;
    // [수정] daily_checkin RPC가 돌려주는 reward/streak/new_gems도 함께 반환하도록 변경.
    // 상점(shop-logic.js)의 handleCheckinClick이 result.reward / result.streak를 alert에
    // 쓰는데, 지금까지는 chatMessage만 반환해서 "+undefined젬... (연속 undefined일째)"처럼
    // 표시되던 문제가 있었음.
    return {
        ok: true,
        chatMessage: row?.chat_message,
        reward: row?.reward,
        streak: row?.streak,
        newGems: row?.new_gems
    };
}

// ==========================================================================
// 확성기 (megaphone) - 티켓 1장 소모해서 전체 유저에게 메시지 브로드캐스트
//
// - 보유 수량 조회는 select만 하고, 실제 차감 + 메시지 등록은 반드시
//   use_megaphone RPC(SECURITY DEFINER) 안에서 원자적으로 처리됨
//   -> 클라이언트가 티켓 개수를 위조하거나 없는데 사용하는 것이 절대 불가능함
// - 등록된 메시지는 megaphone_broadcasts 테이블에 쌓이고, 좌측 사이드바의
//   메시지 리스트(main-logic.js)가 이 테이블을 조회 + realtime 구독해서 보여줌
// (별첨한 megaphone-schema.sql 먼저 실행 필요. shop-schema.sql이 선행되어 있어야 함)
// ==========================================================================

// 내가 보유한 확성기 티켓 개수
async function fetchMyMegaphoneCount() {
    if (!isLoggedIn()) return 0;

    const { data, error } = await supabaseClient
        .from('user_items')
        .select('quantity')
        .eq('user_id', cachedSession.user.id)
        .eq('item_key', 'megaphone_ticket')
        .maybeSingle();

    if (error) {
        console.error('확성기 개수 조회 오류:', error);
        return 0;
    }
    return data?.quantity ?? 0;
}

// 확성기 사용 - 티켓 차감 + 브로드캐스트 등록을 DB(RPC) 트랜잭션 안에서 원자적으로 처리
async function useMegaphone(message) {
    if (!isLoggedIn()) {
        return { ok: false, error: '로그인이 필요합니다.' };
    }

    const { data, error } = await supabaseClient.rpc('use_megaphone', {
        p_message: message
    });

    if (error) {
        console.error('확성기 사용 오류:', error);
        return { ok: false, error: error.message || '확성기 사용 중 문제가 발생했습니다.' };
    }

    const row = Array.isArray(data) ? data[0] : data;
    return { ok: true, broadcastId: row?.broadcast_id, remainingTickets: row?.remaining_tickets };
}

// 확성기 메시지 목록을 페이지 단위로 조회 (id 내림차순, beforeId보다 작은 것만)
// beforeId를 넘기지 않으면 최신 메시지부터 첫 페이지를 가져옴
async function fetchMegaphoneMessages(limit = 20, beforeId = null) {
    let query = supabaseClient
        .from('megaphone_broadcasts')
        .select('id, sender_name, message, created_at, is_system')
        .order('id', { ascending: false })
        .limit(limit);

    if (beforeId !== null && beforeId !== undefined) {
        query = query.lt('id', beforeId);
    }

    const { data, error } = await query;

    if (error) {
        console.error('확성기 메시지 목록 조회 오류:', error);
        return [];
    }
    return data || [];
}

let megaphoneChannel = null;

// 새 확성기 메시지가 등록되는 걸 실시간으로 구독 (좌측 사이드바 리스트 갱신용)
function subscribeToMegaphoneMessages(onNewMessage) {
    unsubscribeFromMegaphoneMessages();

    megaphoneChannel = supabaseClient
        .channel('megaphone-broadcasts')
        .on(
            'postgres_changes',
            { event: 'INSERT', schema: 'public', table: 'megaphone_broadcasts' },
            (payload) => {
                onNewMessage(payload.new);
            }
        )
        .subscribe();
}

function unsubscribeFromMegaphoneMessages() {
    if (megaphoneChannel) {
        supabaseClient.removeChannel(megaphoneChannel);
        megaphoneChannel = null;
    }
}

// ==========================================================================
// 확성기 (megaphone) - 좌측 사이드바 패널 공통 컨트롤러
//
// 이 파일은 모든 페이지에 공통으로 로드되므로, 패널 마크업(#megaphone-message-list,
// #megaphone-use-btn, #megaphone-count-text, #megaphone-modal-*)이 있는 페이지라면
// 어디서든 (index.html, on-log.html 등) 별도 코드 없이 자동으로 동작함.
// ==========================================================================

const MEGAPHONE_PAGE_SIZE = 20;

// 페이지네이션 상태 (id 커서 방식 - 마지막으로 불러온 메시지의 id보다 작은 것부터 다음 페이지)
let megaphoneOldestId = null;
let megaphoneHasMore = true;
let megaphoneLoadingMore = false;
let megaphoneScrollListenerAttached = false;

// 최초 진입/새로고침 시 최신 20개를 불러와 리스트를 새로 채움
async function loadMegaphoneMessages() {
    const list = document.getElementById('megaphone-message-list');
    if (!list) return;

    megaphoneOldestId = null;
    megaphoneHasMore = true;
    megaphoneLoadingMore = false;

    const messages = await fetchMegaphoneMessages(MEGAPHONE_PAGE_SIZE);
    renderMegaphoneMessageList(messages);

    if (messages.length > 0) {
        megaphoneOldestId = messages[messages.length - 1].id;
    }
    megaphoneHasMore = messages.length === MEGAPHONE_PAGE_SIZE;

    attachMegaphoneScrollListener();
}

// 스크롤이 리스트 바닥 근처에 닿으면 다음 20개를 이어서 불러옴
async function loadMoreMegaphoneMessages() {
    const list = document.getElementById('megaphone-message-list');
    if (!list || megaphoneLoadingMore || !megaphoneHasMore) return;

    megaphoneLoadingMore = true;

    const loadingEl = document.createElement('p');
    loadingEl.className = 'megaphone-empty-text megaphone-loading-more';
    loadingEl.textContent = '불러오는 중...';
    list.appendChild(loadingEl);

    const messages = await fetchMegaphoneMessages(MEGAPHONE_PAGE_SIZE, megaphoneOldestId);

    loadingEl.remove();

    if (messages.length > 0) {
        appendMegaphoneMessages(messages);
        megaphoneOldestId = messages[messages.length - 1].id;
    }
    megaphoneHasMore = messages.length === MEGAPHONE_PAGE_SIZE;

    megaphoneLoadingMore = false;
}

// 리스트 컨테이너 스크롤을 구독해서 바닥 근처(40px 이내)에 닿으면 더 불러옴
// (리스너는 한 번만 붙임 - loadMegaphoneMessages가 여러 번 호출돼도 중복 등록 방지)
function attachMegaphoneScrollListener() {
    const list = document.getElementById('megaphone-message-list');
    if (!list || megaphoneScrollListenerAttached) return;

    list.addEventListener('scroll', () => {
        if (list.scrollTop + list.clientHeight >= list.scrollHeight - 40) {
            loadMoreMegaphoneMessages();
        }
    });

    megaphoneScrollListenerAttached = true;
}

// innerHTML 대신 DOM API(textContent)로만 채워서 메시지 안에 태그가 있어도
// 그대로 문자로만 보이도록 함 (XSS 방지)
function renderMegaphoneMessageList(messages) {
    const list = document.getElementById('megaphone-message-list');
    if (!list) return;

    list.innerHTML = '';

    if (!messages || messages.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'megaphone-empty-text';
        empty.textContent = '아직 도착한 메시지가 없습니다.';
        list.appendChild(empty);
        return;
    }

    appendMegaphoneMessages(messages);
}

// 기존 리스트를 지우지 않고 뒤에 이어붙임 (무한 스크롤 다음 페이지용)
function appendMegaphoneMessages(messages) {
    const list = document.getElementById('megaphone-message-list');
    if (!list) return;

    messages.forEach(msg => {
        list.appendChild(buildMegaphoneMessageItem(msg));
    });
}

function buildMegaphoneMessageItem(msg) {
    const item = document.createElement('div');
    item.className = 'megaphone-message-item';

    const senderSpan = document.createElement('span');
    senderSpan.className = 'megaphone-message-sender';
    senderSpan.textContent = (msg.sender_name || '익명') + ':';
    if (msg.is_system) {
        senderSpan.classList.add('megaphone-message-sender-system');
        senderSpan.style.color = '#38bdf8'; // 하늘색 - "시스템" 발신자 이름 강조
    }

    const textSpan = document.createElement('span');
    textSpan.className = 'megaphone-message-text';
    textSpan.textContent = msg.message || '';

    const timeDiv = document.createElement('div');
    timeDiv.className = 'megaphone-message-time';
    timeDiv.textContent = formatMegaphoneTime(msg.created_at);

    item.appendChild(senderSpan);
    item.appendChild(textSpan);
    item.appendChild(timeDiv);
    return item;
}

function formatMegaphoneTime(isoString) {
    if (!isoString) return '';
    const d = new Date(isoString);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
}

// realtime 구독 콜백 - 새 메시지가 등록되면 리스트 맨 위에 바로 추가
// (무한 스크롤로 아래쪽에 과거 메시지들이 쌓여있을 수 있으므로 더 이상 개수 제한으로
//  잘라내지 않음 - 잘라내면 스크롤해서 불러온 과거 기록이 사라져 버림)
function onNewMegaphoneMessage(msg) {
    const list = document.getElementById('megaphone-message-list');
    if (!list) return;

    // "아직 메시지가 없습니다" 안내 문구가 떠 있으면 지움
    const empty = list.querySelector('.megaphone-empty-text');
    if (empty) empty.remove();

    list.insertBefore(buildMegaphoneMessageItem(msg), list.firstChild);
}

// 보유 티켓 수를 조회해서 패널 텍스트/버튼 활성화 상태를 갱신
async function refreshMegaphonePanel() {
    const btn = document.getElementById('megaphone-use-btn');
    const countText = document.getElementById('megaphone-count-text');
    if (!btn || !countText) return;

    if (!isLoggedIn()) {
        countText.textContent = '로그인 후 이용 가능';
        btn.disabled = true;
        return;
    }

    const count = await fetchMyMegaphoneCount();
    countText.textContent = `보유: ${count}장`;
    btn.disabled = count <= 0;
}

function openMegaphoneModal() {
    if (!isLoggedIn()) {
        alert('로그인 후 이용해주세요.');
        return;
    }

    const input = document.getElementById('megaphone-modal-input');
    if (input) input.value = '';

    document.getElementById('megaphone-modal-overlay')?.classList.remove('hidden');
    input?.focus();
}

function closeMegaphoneModal() {
    document.getElementById('megaphone-modal-overlay')?.classList.add('hidden');
}

async function submitMegaphoneMessage() {
    const input = document.getElementById('megaphone-modal-input');
    const message = (input?.value || '').trim();

    if (!message) {
        alert('메시지를 입력해주세요.');
        return;
    }

    // 실제로 티켓을 소모하기 전에 먼저 금지어/위반 횟수부터 확인
    // (여기서 위반이 기록되어야 5회/8회 카운트가 정상적으로 쌓임)
    const violation = await checkFilterViolation('megaphone', message);
    if (violation.blocked) {
        alert(violation.message || '메시지에 사용할 수 없는 단어가 포함되어 있습니다.');
        return;
    }

    // 여기서 티켓 개수를 미리 확인하지 않음 - 실제 판정은 use_megaphone RPC 안에서
    // 서버가 안전하게 처리하고, 결과(성공/실패)만 그대로 보여줌
    // 성공 시 리스트 갱신은 realtime 구독(onNewMegaphoneMessage)이 알아서 처리함
    const result = await useMegaphone(message);

    if (!result.ok) {
        alert(result.error || '확성기 사용 중 문제가 발생했습니다.');
        await refreshMegaphonePanel();
        return;
    }

    closeMegaphoneModal();
    await refreshMegaphonePanel();
}

// 이 페이지에 확성기 패널이 있으면(어느 페이지든) 자동으로 초기화
document.addEventListener('DOMContentLoaded', () => {
    if (document.getElementById('megaphone-message-list')) {
        loadMegaphoneMessages();
        subscribeToMegaphoneMessages(onNewMegaphoneMessage);
    }
    if (document.getElementById('megaphone-use-btn')) {
        refreshMegaphonePanel();
    }
});

// 로그인/로그아웃 시 확성기 보유 수량 & 버튼 상태를 다시 확인
window.addEventListener('undergarden:auth-changed', () => {
    if (document.getElementById('megaphone-use-btn')) {
        refreshMegaphonePanel();
    }
});

// ==========================================================================
// 채팅방 명령어 (/강퇴, /차단, /도박, /입금, /출금, /복권, /방랭킹, /전체랭킹, /청소)
//
// 실행 순서/RLS 처리는 전부 chat-commands-schema.sql 의 SECURITY DEFINER
// 함수들 안에서 이루어짐. 이 섹션은 그 함수들을 호출하는 얇은 wrapper.
// ==========================================================================

// --- 방 참가자 프레즌스 (입장/하트비트/퇴장 시 호출) ---
async function recordRoomPresence(roomId) {
    if (!isLoggedIn() || !roomId) return;
    const { error } = await supabaseClient.rpc('record_room_presence', { p_room_id: roomId });
    if (error) console.error('방 프레즌스 기록 오류:', error);
}

async function clearRoomPresence(roomId) {
    if (!roomId) return;
    const { error } = await supabaseClient.rpc('clear_room_presence', { p_room_id: roomId });
    if (error) console.error('방 프레즌스 정리 오류:', error);
}

// 탭 종료/새로고침 시에도 살아남는 프레즌스 정리 (leaveChatRoomBeacon과 같은 패턴)
function clearRoomPresenceBeacon(roomId) {
    if (!roomId || !cachedSession?.access_token) return;
    const url = `${SUPABASE_URL}/rest/v1/rpc/clear_room_presence`;
    fetch(url, {
        method: 'POST',
        keepalive: true,
        headers: {
            'Content-Type': 'application/json',
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': `Bearer ${cachedSession.access_token}`
        },
        body: JSON.stringify({ p_room_id: roomId })
    }).catch(() => {});
}

// --- 강퇴 ---
async function checkRoomKick(roomId) {
    const { data, error } = await supabaseClient.rpc('check_room_kick', { p_room_id: roomId });
    if (error) {
        console.error('강퇴 여부 확인 오류:', error);
        return false;
    }
    return data === true;
}

async function kickRoomUser(roomId, targetNickname) {
    const { data, error } = await supabaseClient.rpc('kick_room_user', {
        p_room_id: roomId,
        p_target_nickname: targetNickname
    });

    if (error) {
        console.error('강퇴 처리 오류:', error);
        return { ok: false, error: error.message || '강퇴 처리 중 문제가 발생했습니다.' };
    }

    const row = Array.isArray(data) ? data[0] : data;
    return { ok: true, targetUserId: row?.target_user_id, targetNickname: row?.target_nickname };
}

// --- 차단 ---
async function checkRoomBlock(roomId) {
    const { data, error } = await supabaseClient.rpc('check_room_block', { p_room_id: roomId });
    if (error) {
        console.error('차단 여부 확인 오류:', error);
        return false;
    }
    return data === true;
}

async function blockUserRemote(targetNickname) {
    const { error } = await supabaseClient.rpc('block_user', { p_target_nickname: targetNickname });
    if (error) {
        console.error('차단 처리 오류:', error);
        return { ok: false, error: error.message || '차단 처리 중 문제가 발생했습니다.' };
    }
    return { ok: true };
}

// --- 도박 ---
async function gambleGems(roomId, amount) {
    const { data, error } = await supabaseClient.rpc('gamble_gems', { p_room_id: roomId, p_amount: amount });
    if (error) {
        console.error('도박 처리 오류:', error);
        return { ok: false, error: error.message || '도박 처리 중 문제가 발생했습니다.' };
    }
    const row = Array.isArray(data) ? data[0] : data;
    return { ok: true, chatMessage: row?.chat_message };
}

// --- 은행 ---
// 결과 메시지는 서버(bank_deposit/bank_withdraw RPC)가 직접 만들어 chat_messages에
// insert함. 클라이언트는 결과 텍스트를 다시 만들지 않고 서버가 준 메시지를 그대로 표시.
async function bankDeposit(roomId, amount) {
    const { data, error } = await supabaseClient.rpc('bank_deposit', { p_room_id: roomId, p_amount: amount });
    if (error) {
        console.error('입금 오류:', error);
        return { ok: false, error: error.message || '입금 중 문제가 발생했습니다.' };
    }
    const row = Array.isArray(data) ? data[0] : data;
    return { ok: true, chatMessage: row?.chat_message };
}

async function bankWithdraw(roomId, amount) {
    const { data, error } = await supabaseClient.rpc('bank_withdraw', { p_room_id: roomId, p_amount: amount });
    if (error) {
        console.error('출금 오류:', error);
        return { ok: false, error: error.message || '출금 중 문제가 발생했습니다.' };
    }
    const row = Array.isArray(data) ? data[0] : data;
    return { ok: true, chatMessage: row?.chat_message };
}

async function fetchBankBalance() {
    const { data, error } = await supabaseClient.rpc('bank_balance');
    if (error) {
        console.error('은행 잔액 조회 오류:', error);
        return { gems: 0, bankGems: 0 };
    }
    const row = Array.isArray(data) ? data[0] : data;
    return { gems: row?.gems ?? 0, bankGems: row?.bank_gems ?? 0 };
}

// --- 송금 (닉네임으로 다른 유저에게 젬 전달) ---
// 서버 RPC(send_gems)가 잔액 차감/지급뿐 아니라 결과 메시지 자체도
// 검증된 값으로 직접 만들어서 chat_messages에 insert함.
// -> 클라이언트가 결과 문자열을 직접 만들어 보내지 않으므로,
//    누가 실제로 젬을 보내지도 않고 "송금 완료" 카드를 위조하는 것이 불가능해짐.
async function sendGems(roomId, targetNickname, amount) {
    const { data, error } = await supabaseClient.rpc('send_gems', {
        p_room_id: roomId,
        p_target_nickname: targetNickname,
        p_amount: amount
    });

    if (error) {
        console.error('송금 오류:', error);
        return { ok: false, error: error.message || '송금 중 문제가 발생했습니다.' };
    }

    const row = Array.isArray(data) ? data[0] : data;
    return { ok: true, chatMessage: row?.chat_message, newGems: row?.new_gems };
}

// --- 복권 ---
async function buyLottoTicket(roomId) {
    const { data, error } = await supabaseClient.rpc('buy_lotto_ticket', { p_room_id: roomId });
    if (error) {
        console.error('복권 구매 오류:', error);
        return { ok: false, error: error.message || '복권 구매 중 문제가 발생했습니다.' };
    }
    const row = Array.isArray(data) ? data[0] : data;
    return { ok: true, chatMessage: row?.chat_message };
}

async function fetchMyLottoStatus() {
    const { data, error } = await supabaseClient.rpc('my_lotto_status');
    if (error) {
        console.error('복권 현황 조회 오류:', error);
        return null;
    }
    const row = Array.isArray(data) ? data[0] : data;
    return row || null;
}

// --- 잔액 확인 (/잔액) - 서버가 검증된 잔액으로 메시지까지 직접 만들어 저장 ---
async function checkMyBalancePublic(roomId) {
    const { data, error } = await supabaseClient.rpc('my_balance_check', { p_room_id: roomId });
    if (error) {
        console.error('잔액 확인 오류:', error);
        return { ok: false, error: error.message || '잔액 확인 중 문제가 발생했습니다.' };
    }
    const row = Array.isArray(data) ? data[0] : data;
    return { ok: true, chatMessage: row?.chat_message };
}

// --- 랭킹 ---
// 이제 두 함수 모두 랭킹 계산 + 메시지 생성 + chat_messages insert를 서버(RPC)
// 안에서 한 번에 처리함. 클라이언트는 텍스트를 만들지 않고 결과 메시지만 표시.
async function getRoomRanking(roomId) {
    const { data, error } = await supabaseClient.rpc('get_room_ranking', { p_room_id: roomId });
    if (error) {
        console.error('방 랭킹 조회 오류:', error);
        return { ok: false, error: error.message || '방 랭킹 조회 중 문제가 발생했습니다.' };
    }
    const row = Array.isArray(data) ? data[0] : data;
    return { ok: true, chatMessage: row?.chat_message };
}

async function getGlobalRanking(roomId) {
    const { data, error } = await supabaseClient.rpc('get_global_ranking', { p_room_id: roomId });
    if (error) {
        console.error('전체 랭킹 조회 오류:', error);
        return { ok: false, error: error.message || '전체 랭킹 조회 중 문제가 발생했습니다.' };
    }
    const row = Array.isArray(data) ? data[0] : data;
    return { ok: true, chatMessage: row?.chat_message };
}

// --- 청소 (방장이면 서버 전체 삭제) ---
async function clearRoomChatRemote(roomId) {
    const { error } = await supabaseClient.rpc('clear_room_chat', { p_room_id: roomId });
    if (error) {
        console.error('방 채팅 전체 삭제 오류:', error);
        return { ok: false, error: error.message || '전체 삭제 중 문제가 발생했습니다.' };
    }
    return { ok: true };
}

// --- 명령어 실행 결과를 실제 채팅 메시지(message_type='command')로 공개 전송 ---
// (/차단 은 이 함수를 쓰지 않고 로컬 전용으로만 처리됨 - main-logic.js 참고)
async function postCommandResultRemote(roomId, text) {
    const { data, error } = await supabaseClient.rpc('post_command_result', {
        p_room_id: roomId,
        p_text: text
    });

    if (error) {
        console.error('명령어 결과 공개 전송 오류:', error);
        return null;
    }
    return Array.isArray(data) ? data[0] : data;
}

// --- 방 인원 리스트 (좌측 사이드바용, 45초 이내 하트비트 기준 실시간 접속자) ---
async function getRoomParticipants(roomId) {
    const { data, error } = await supabaseClient.rpc('get_room_participants', { p_room_id: roomId });
    if (error) {
        console.error('방 인원 조회 오류:', error);
        return [];
    }
    return data || [];
}
