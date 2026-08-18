/* ==========================================================================
   프로필 (닉네임/나이/성별/지역)
   - main-logic.js에서 그대로 옮겨온 것으로, index.html / on-log.html / board.html 등
     "우측 프로필 박스"가 있는 모든 페이지에서 공통으로 사용
   - 의존하는 함수(isLoggedIn, fetchMyProfile, saveMyProfile, fetchMyItems,
     updateCachedSender, renderAuthZone, cachedSession)는 전부 supabase-client.js에
     있으므로, 이 파일보다 supabase-client.js가 먼저 로드되어 있어야 함
   - 닉네임 변경권(nickname_change_ticket) / 3일 쿨다운 로직은 main-logic.js와
     완전히 동일하게 맞춰서, 페이지마다 동작이 달라지지 않도록 함
   ========================================================================== */

let profileOriginalNickname = '';
let profileNicknameLocked = false;      // 3일 제한이 아직 안 지났는지
let profileTicketQty = 0;               // 보유한 닉네임 변경권 개수
let profileOriginalAvatarUrl = '';      // 현재 저장된 프로필 사진 URL (없으면 기본 이미지 표시)

// 닉네임/나이/성별/지역 4칸 + 프로필 사진 입력칸을 한번에 활성화/비활성화(회색 처리)
function setProfileFieldsDisabled(disabled) {
    ['profile-nickname', 'profile-age', 'profile-gender', 'profile-region', 'profile-avatar-input'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.disabled = disabled;
    });
}

// 프로필 박스 상단의 미리보기 <img id="profile-avatar-preview">에 사진을 반영.
// url이 없으면(비로그인/미설정) 기본(익명) 이미지를 보여줌
function setProfileAvatarPreview(url) {
    const img = document.getElementById('profile-avatar-preview');
    if (img) img.src = url || DEFAULT_AVATAR_SRC;
}

async function refreshProfileBox() {
    const box = document.getElementById('profile-box');
    if (!box) return;

    const guestMsg = document.getElementById('profile-guest-msg');
    const saveBtn = document.querySelector('.profile-save-btn');

    if (!isLoggedIn()) {
        // 비로그인: 4칸 전부 확실히 잠금 (html에 기본 disabled로 박혀있지만, 방 이동 등으로
        // 로그인 -> 로그아웃 전환될 때도 다시 잠기도록 명시적으로 처리)
        setProfileFieldsDisabled(true);
        guestMsg.classList.remove('hidden');
        if (saveBtn) saveBtn.disabled = true;
        document.getElementById('profile-nickname').value = '';
        document.getElementById('profile-age').value = '';
        document.getElementById('profile-gender').value = '';
        document.getElementById('profile-region').value = '';
        profileOriginalNickname = '';
        profileTicketQty = 0;
        profileOriginalAvatarUrl = '';
        setProfileAvatarPreview(null);
        applyNicknameCooldownUI(null);
        updateProfileSaveButtonUI();
        return;
    }

    // 로그인 확인은 동기(sync)라 여기까지는 즉시 도달함.
    // 실제 프로필/아이템 데이터(fetchMyProfile, fetchMyItems)는 네트워크 요청이라
    // 시간이 걸리므로, 그걸 기다리지 않고 일단 입력창부터 먼저 풀어줌(회색 -> 활성).
    // 값은 비어있다가 아래 fetch가 끝나면 실제 값으로 덮어써짐.
    guestMsg.classList.add('hidden');
    setProfileFieldsDisabled(false);
    if (saveBtn) saveBtn.disabled = false;

    const [profile, myItems] = await Promise.all([
        fetchMyProfile(),
        fetchMyItems()
    ]);

    profileOriginalNickname = profile?.nickname || '';
    profileTicketQty = myItems.find(i => i.item_key === 'nickname_change_ticket')?.quantity || 0;

    document.getElementById('profile-nickname').value = profileOriginalNickname;
    document.getElementById('profile-age').value = profile?.age || '';
    document.getElementById('profile-gender').value = profile?.gender || '';
    document.getElementById('profile-region').value = profile?.region || '';

    profileOriginalAvatarUrl = profile?.avatar_url || '';
    setProfileAvatarPreview(profileOriginalAvatarUrl);

    applyNicknameCooldownUI(profile?.nickname_changed_at || null);
    updateProfileSaveButtonUI();
}

// 마지막으로 닉네임을 바꾼 지 3일이 안 지났으면 안내 문구를 보여줌.
// 단, 닉네임 변경권을 보유하고 있으면 입력창은 계속 열어둠(잠그지 않음).
function applyNicknameCooldownUI(nicknameChangedAt) {
    const nicknameInput = document.getElementById('profile-nickname');
    const nicknameHint = document.getElementById('profile-nickname-hint');
    if (!nicknameInput || !nicknameHint) return;

    // 로그아웃 상태면 쿨다운 여부와 상관없이 항상 잠금 (이 함수가 임의로 풀어버리지 않도록)
    if (!isLoggedIn()) {
        profileNicknameLocked = false;
        nicknameInput.disabled = true;
        nicknameHint.classList.add('hidden');
        return;
    }

    if (!nicknameChangedAt) {
        profileNicknameLocked = false;
        nicknameInput.disabled = false;
        nicknameHint.classList.add('hidden');
        return;
    }

    const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;
    const cooldownEndsAt = new Date(nicknameChangedAt).getTime() + THREE_DAYS_MS;
    const stillLocked = Date.now() < cooldownEndsAt;

    profileNicknameLocked = stillLocked;

    // 잠긴 상태라도 티켓이 있으면 입력은 가능하게 열어줌 (저장 시점에 티켓이 쓰임)
    nicknameInput.disabled = stillLocked && profileTicketQty <= 0;
    nicknameHint.classList.toggle('hidden', !stillLocked);
}

// 닉네임을 실제로 건드렸고, 아직 잠금 기간이면서 티켓이 있을 때만
// "저장" 버튼을 "티켓 사용하기"로 바꿔줌
function updateProfileSaveButtonUI() {
    const saveBtn = document.querySelector('.profile-save-btn');
    const nicknameInput = document.getElementById('profile-nickname');
    if (!saveBtn || !nicknameInput) return;

    const currentValue = nicknameInput.value.trim();
    const isNicknameChanged = currentValue.toLowerCase() !== (profileOriginalNickname || '').trim().toLowerCase();
    const willUseTicket = isNicknameChanged && profileNicknameLocked && profileTicketQty > 0;

    if (willUseTicket) {
        saveBtn.innerHTML = '<img src="../icon/edit-ticket-icon.png" class="profile-ticket-icon" alt="">티켓 사용하기';
        saveBtn.classList.add('profile-save-btn-ticket');
    } else {
        saveBtn.textContent = '저장';
        saveBtn.classList.remove('profile-save-btn-ticket');
    }
}

document.getElementById('profile-nickname')?.addEventListener('input', updateProfileSaveButtonUI);

async function submitProfileSave() {
    if (!isLoggedIn()) {
        alert('로그인 후 이용해주세요.');
        signInWithKakao();
        return;
    }

    const nickname = document.getElementById('profile-nickname').value.trim();
    const ageRaw = document.getElementById('profile-age').value;
    const age = ageRaw ? parseInt(ageRaw, 10) : null;
    const gender = document.getElementById('profile-gender').value || null;
    const region = document.getElementById('profile-region').value.trim();

    if (age !== null && (isNaN(age) || age < 1 || age > 120)) {
        alert('나이를 정확히 입력해주세요.');
        return;
    }

    const saveBtn = document.querySelector('.profile-save-btn');
    if (saveBtn) saveBtn.disabled = true;

    const result = await saveMyProfile({ nickname, age, gender, region });

    if (saveBtn) saveBtn.disabled = false;

    const savedMsg = document.getElementById('profile-saved-msg');
    if (result.ok) {
        savedMsg.classList.remove('hidden');
        setTimeout(() => savedMsg.classList.add('hidden'), 2000);

        // 방금 저장된 nickname_changed_at 기준으로 잠금 상태를 바로 반영
        profileOriginalNickname = result.data?.nickname || nickname;

        // 닉네임 변경권을 써서 저장한 경우, 보유 개수를 갱신해둠
        const myItems = await fetchMyItems();
        profileTicketQty = myItems.find(i => i.item_key === 'nickname_change_ticket')?.quantity || 0;

        applyNicknameCooldownUI(result.data?.nickname_changed_at || null);
        updateProfileSaveButtonUI();

        // 저장 직후 navbar의 닉네임 표시도 즉시 갱신
        await updateCachedSender(cachedSession);
        renderAuthZone(cachedSession);
    } else {
        // 닉네임 중복, 3일 제한 등 서버(RPC)가 준 구체적인 사유를 그대로 보여줌
        alert(result.error || '프로필 저장 중 문제가 발생했습니다.');
    }
}
