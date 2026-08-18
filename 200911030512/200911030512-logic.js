// ==========================================================================
// 관리자 페이지 로직
//
// - 로그인 세션 + profiles.is_admin 이 true 인 계정만 접근 가능
// - 실제 권한 검증은 전부 서버(Supabase RPC, admin_* 함수들)에서 이루어짐
//   → 이 파일/경로가 노출되어도 관리자가 아니면 데이터를 가져올 수 없음
// - admin-schema.sql 을 Supabase에 먼저 실행해야 아래 RPC들이 동작함
// ==========================================================================

const SUPABASE_URL = "https://pmoxmrzjflqqwsiacwrs.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBtb3htcnpqZmxxcXdzaWFjd3JzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQwMjcyOTcsImV4cCI6MjA5OTYwMzI5N30.cEiAeN22YDc-dV77DAZulr-1pigOuOG3Ttmjq_zgqdI";

const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let currentSession = null;

// ==========================================================================
// 접근 제어 (로그인 + is_admin 확인)
// ==========================================================================

function setGateMessage(message, denied) {
    const gateScreen = document.getElementById('gate-screen');
    const gateMessage = document.getElementById('gate-message');
    gateMessage.textContent = message;
    if (denied) {
        gateScreen.classList.add('gate-denied');
    }
}

async function initAdminAccess() {
    const { data, error } = await supabaseClient.auth.getSession();

    if (error) {
        console.error('세션 조회 오류:', error);
        setGateMessage('세션 확인 중 오류가 발생했습니다.', true);
        return;
    }

    currentSession = data?.session ?? null;

    if (!currentSession || !currentSession.user) {
        setGateMessage('로그인이 필요합니다. 메인 사이트에서 먼저 로그인해주세요.', true);
        return;
    }

    const { data: isAdmin, error: adminError } = await supabaseClient.rpc('admin_check_is_admin');

    if (adminError) {
        console.error('관리자 확인 오류:', adminError);
        setGateMessage('권한 확인 중 오류가 발생했습니다.', true);
        return;
    }

    if (!isAdmin) {
        setGateMessage('관리자 권한이 없는 계정입니다.', true);
        return;
    }

    // 통과 - 관리자 앱 렌더링
    document.getElementById('gate-screen').classList.add('hidden');
    document.getElementById('admin-app').classList.remove('hidden');

    const whoami = document.getElementById('admin-whoami');
    whoami.textContent = currentSession.user.email || currentSession.user.id;

    initSidebarNav();
    initDashboard();
    initUserPanel();
    initShopPanel();
    initFilterPanel();

    loadDashboardStats();
    loadDbUsage();
}

document.getElementById('admin-logout-btn')?.addEventListener('click', async () => {
    await supabaseClient.auth.signOut();
    window.location.href = '/index.html';
});

initAdminAccess();

// ==========================================================================
// 사이드바 메뉴 전환
// ==========================================================================

function initSidebarNav() {
    const navButtons = document.querySelectorAll('.admin-nav-btn');
    navButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            navButtons.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            document.querySelectorAll('.admin-panel').forEach(p => p.classList.remove('active'));
            document.getElementById(`panel-${btn.dataset.panel}`)?.classList.add('active');

            if (btn.dataset.panel === 'shop') {
                loadShopItems();
            }

            if (btn.dataset.panel === 'filter') {
                loadFilterWords();
            }

            if (btn.dataset.panel === 'ban') {
                loadBanList(1);
            }

            if (btn.dataset.panel === 'warning') {
                loadWarningList(1);
            }
        });
    });
}

// ==========================================================================
// 대시보드
// ==========================================================================

function initDashboard() {
    document.getElementById('dashboard-refresh-btn')?.addEventListener('click', () => {
        loadDashboardStats();
        loadDbUsage();
    });
}

async function loadDashboardStats() {
    const { data, error } = await supabaseClient.rpc('admin_dashboard_stats');

    if (error) {
        console.error('대시보드 통계 조회 오류:', error);
        alert('대시보드 통계를 불러오지 못했습니다: ' + (error.message || ''));
        return;
    }

    document.getElementById('stat-total-users').textContent = formatNumber(data?.total_users);
    document.getElementById('stat-total-rooms').textContent = formatNumber(data?.total_rooms);
    document.getElementById('stat-total-posts').textContent = formatNumber(data?.total_posts);
    document.getElementById('stat-total-logs').textContent = formatNumber(data?.total_logs);
}

// Supabase 무료 플랜 DB 용량 한도: 500MB
const DB_LIMIT_BYTES = 500 * 1024 * 1024;

async function loadDbUsage() {
    const dbText = document.getElementById('usage-db-text');
    const dbBar = document.getElementById('usage-db-bar');

    const { data, error } = await supabaseClient.rpc('admin_db_usage');

    if (error) {
        console.error('DB 용량 조회 오류:', error);
        dbText.textContent = '조회 불가';
        return;
    }

    setUsageBar(dbBar, dbText, data?.db_size_bytes, DB_LIMIT_BYTES);
}

function setUsageBar(barEl, textEl, usedBytes, limitBytes) {
    if (usedBytes === null || usedBytes === undefined) {
        textEl.textContent = '조회 불가';
        return;
    }
    const percent = Math.min(100, (usedBytes / limitBytes) * 100);
    barEl.style.width = percent.toFixed(1) + '%';
    barEl.classList.remove('usage-warn', 'usage-danger');
    if (percent >= 90) barEl.classList.add('usage-danger');
    else if (percent >= 70) barEl.classList.add('usage-warn');

    textEl.textContent = `${formatBytes(usedBytes)} / ${formatBytes(limitBytes)} (${percent.toFixed(1)}%)`;
}

function formatBytes(bytes) {
    if (bytes === null || bytes === undefined) return '-';
    const mb = bytes / (1024 * 1024);
    if (mb >= 1024) return (mb / 1024).toFixed(2) + 'GB';
    return mb.toFixed(1) + 'MB';
}

function formatNumber(n) {
    if (n === null || n === undefined) return '-';
    return Number(n).toLocaleString('ko-KR');
}

// ==========================================================================
// 유저 관리
// ==========================================================================

const USER_PAGE_SIZE = 20;
let currentUserQuery = '';
let currentUserPage = 1;

function initUserPanel() {
    const searchBtn = document.getElementById('user-search-btn');
    const searchInput = document.getElementById('user-search-input');

    searchBtn.addEventListener('click', () => searchUsers(searchInput.value.trim(), 1));
    searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') searchUsers(searchInput.value.trim(), 1);
    });

    document.getElementById('user-detail-close-btn').addEventListener('click', closeUserDetailModal);
    document.getElementById('user-detail-overlay').addEventListener('click', (e) => {
        if (e.target.id === 'user-detail-overlay') closeUserDetailModal();
    });

    // 최초 진입 시 최근 가입자 20명 미리 표시
    searchUsers('', 1);
}

async function searchUsers(query, page) {
    currentUserQuery = query || '';
    currentUserPage = page || 1;

    const tbody = document.getElementById('user-table-body');
    const pagination = document.getElementById('user-pagination');
    tbody.innerHTML = `<tr><td colspan="9" class="table-empty">검색 중...</td></tr>`;
    pagination.innerHTML = '';

    const { data, error } = await supabaseClient.rpc('admin_search_users', {
        p_query: currentUserQuery || null,
        p_page: currentUserPage,
        p_page_size: USER_PAGE_SIZE
    });

    if (error) {
        console.error('유저 검색 오류:', error);
        tbody.innerHTML = `<tr><td colspan="9" class="table-empty">검색 중 오류가 발생했습니다: ${escapeHtml(error.message || '')}</td></tr>`;
        return;
    }

    if (!data || data.length === 0) {
        tbody.innerHTML = `<tr><td colspan="9" class="table-empty">검색 결과가 없습니다.</td></tr>`;
        return;
    }

    // 각 row에 담겨오는 total_count로 전체 페이지 수 계산
    const totalCount = Number(data[0]?.total_count ?? data.length);

    tbody.innerHTML = '';
    data.forEach(u => {
        const tr = document.createElement('tr');
        tr.className = 'clickable-row';
        tr.addEventListener('click', () => openUserDetailModal(u.user_id));

        tr.innerHTML = `
            <td>${escapeHtml(u.nickname || '(미설정)')}</td>
            <td>${escapeHtml(u.email || '-')}</td>
            <td>${escapeHtml(formatAgeGender(u.age, u.gender))}</td>
            <td>${escapeHtml(u.region || '-')}</td>
            <td>${formatNumber(u.gems)}</td>
            <td>${formatNumber(u.checkin_streak)}</td>
            <td>${formatDate(u.created_at)}</td>
            <td>${formatDate(u.last_sign_in_at)}</td>
            <td>${u.is_admin ? '<span class="badge badge-admin">관리자</span>' : '-'}</td>
        `;
        tbody.appendChild(tr);
    });

    renderUserPagination(totalCount);
}

function renderUserPagination(totalCount) {
    const pagination = document.getElementById('user-pagination');
    const totalPages = Math.max(1, Math.ceil(totalCount / USER_PAGE_SIZE));
    pagination.innerHTML = '';

    if (totalPages <= 1) return;

    const makeBtn = (label, page, opts = {}) => {
        const btn = document.createElement('button');
        btn.className = 'pagination-btn';
        btn.textContent = label;
        if (opts.active) btn.classList.add('active');
        if (opts.disabled) btn.disabled = true;
        if (!opts.disabled && !opts.active) {
            btn.addEventListener('click', () => searchUsers(currentUserQuery, page));
        }
        return btn;
    };

    const makeEllipsis = () => {
        const span = document.createElement('span');
        span.className = 'pagination-ellipsis';
        span.textContent = '…';
        return span;
    };

    // 이전 버튼
    pagination.appendChild(makeBtn('<', currentUserPage - 1, { disabled: currentUserPage <= 1 }));

    // 현재 페이지를 중심으로 한 윈도우 (최대 5개)
    const windowSize = 5;
    let start = Math.max(1, currentUserPage - Math.floor(windowSize / 2));
    let end = Math.min(totalPages, start + windowSize - 1);
    start = Math.max(1, end - windowSize + 1);

    if (start > 1) {
        pagination.appendChild(makeBtn('1', 1));
        if (start > 2) pagination.appendChild(makeEllipsis());
    }

    for (let p = start; p <= end; p++) {
        pagination.appendChild(makeBtn(String(p), p, { active: p === currentUserPage }));
    }

    if (end < totalPages) {
        if (end < totalPages - 1) pagination.appendChild(makeEllipsis());
        pagination.appendChild(makeBtn(String(totalPages), totalPages));
    }

    // 다음 버튼
    pagination.appendChild(makeBtn('>', currentUserPage + 1, { disabled: currentUserPage >= totalPages }));
}

async function openUserDetailModal(userId) {
    const overlay = document.getElementById('user-detail-overlay');
    const body = document.getElementById('user-detail-body');
    body.innerHTML = `<p class="table-empty">불러오는 중...</p>`;
    overlay.classList.remove('hidden');

    const [detailRes, itemsRes] = await Promise.all([
        supabaseClient.rpc('admin_get_user_detail', { p_user_id: userId }),
        supabaseClient.rpc('admin_get_user_items', { p_user_id: userId })
    ]);

    if (detailRes.error) {
        console.error('유저 상세 조회 오류:', detailRes.error);
        body.innerHTML = `<p class="table-empty">불러오지 못했습니다: ${escapeHtml(detailRes.error.message || '')}</p>`;
        return;
    }

    const u = detailRes.data;
    const items = itemsRes.data || [];

    if (!u) {
        body.innerHTML = `<p class="table-empty">유저 정보를 찾을 수 없습니다.</p>`;
        return;
    }

    const provider = u.raw_app_meta_data?.provider || '-';

    body.innerHTML = `
        <dl>
            <dt>user_id</dt><dd>${escapeHtml(u.user_id)}</dd>
            <dt>닉네임</dt><dd>${escapeHtml(u.nickname || '(미설정)')}</dd>
            <dt>이메일</dt><dd>${escapeHtml(u.email || '-')}</dd>
            <dt>로그인 방식</dt><dd>${escapeHtml(provider)}</dd>
            <dt>나이/성별</dt><dd>${escapeHtml(formatAgeGender(u.age, u.gender))}</dd>
            <dt>지역</dt><dd>${escapeHtml(u.region || '-')}</dd>
            <dt>젬 잔액</dt><dd>${formatNumber(u.gems)}</dd>
            <dt>연속 출석</dt><dd>${formatNumber(u.checkin_streak)}일 (마지막: ${escapeHtml(u.last_checkin_date || '-')})</dd>
            <dt>닉네임 변경일</dt><dd>${formatDate(u.nickname_changed_at)}</dd>
            <dt>작성 게시물 수</dt><dd>${formatNumber(u.post_count)}</dd>
            <dt>가입일</dt><dd>${formatDate(u.created_at)}</dd>
            <dt>이메일 인증</dt><dd>${formatDate(u.email_confirmed_at)}</dd>
            <dt>최근 로그인</dt><dd>${formatDate(u.last_sign_in_at)}</dd>
            <dt>관리자 여부</dt><dd>${u.is_admin ? '<span class="badge badge-admin">관리자</span>' : '아니오'}</dd>
        </dl>

        <div class="user-detail-section-title">보유 아이템</div>
        <div class="item-chip-list">
            ${items.length === 0
                ? '<span class="table-empty" style="padding:0;">보유 아이템이 없습니다.</span>'
                : items.map(it => `<span class="item-chip">${escapeHtml(it.item_key)} × ${formatNumber(it.quantity)}</span>`).join('')}
        </div>
    `;
}

function closeUserDetailModal() {
    document.getElementById('user-detail-overlay').classList.add('hidden');
}

function formatAgeGender(age, gender) {
    const g = gender === 'male' ? '남' : gender === 'female' ? '여' : (gender || '');
    if (!age && !g) return '-';
    return `${age ? age + '세' : ''} ${g}`.trim();
}

function formatDate(isoString) {
    if (!isoString) return '-';
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return '-';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${y}.${m}.${day} ${hh}:${mm}`;
}

function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// ==========================================================================
// 상점 관리
// ==========================================================================

function initShopPanel() {
    document.getElementById('shop-add-btn').addEventListener('click', () => openShopEditModal(null));
    document.getElementById('shop-edit-close-btn').addEventListener('click', closeShopEditModal);
    document.getElementById('shop-edit-cancel-btn').addEventListener('click', closeShopEditModal);
    document.getElementById('shop-edit-overlay').addEventListener('click', (e) => {
        if (e.target.id === 'shop-edit-overlay') closeShopEditModal();
    });
    document.getElementById('shop-edit-form').addEventListener('submit', submitShopEditForm);
}

let shopItemsCache = [];

async function loadShopItems() {
    const tbody = document.getElementById('shop-table-body');
    tbody.innerHTML = `<tr><td colspan="7" class="table-empty">불러오는 중...</td></tr>`;

    const { data, error } = await supabaseClient.rpc('admin_shop_list');

    if (error) {
        console.error('상점 목록 조회 오류:', error);
        tbody.innerHTML = `<tr><td colspan="7" class="table-empty">불러오지 못했습니다: ${escapeHtml(error.message || '')}</td></tr>`;
        return;
    }

    shopItemsCache = data || [];

    if (shopItemsCache.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="table-empty">등록된 아이템이 없습니다.</td></tr>`;
        return;
    }

    tbody.innerHTML = '';
    shopItemsCache.forEach(item => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td>${formatNumber(item.sort_order)}</td>
            <td>${item.icon ? `<img class="shop-icon-preview" src="../icon/${escapeHtml(item.icon)}" alt="" onerror="this.style.opacity=0.2">` : '-'}</td>
            <td>${escapeHtml(item.item_key)}</td>
            <td>${escapeHtml(item.name)}</td>
            <td>${formatNumber(item.price)}</td>
            <td>${item.is_active ? '<span class="badge badge-active">활성</span>' : '<span class="badge badge-inactive">비활성</span>'}</td>
            <td>
                <button class="mini-btn shop-edit-row-btn" data-id="${item.id}">수정</button>
                <button class="danger-btn shop-delete-row-btn" data-id="${item.id}">삭제</button>
            </td>
        `;
        tbody.appendChild(tr);
    });

    tbody.querySelectorAll('.shop-edit-row-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const item = shopItemsCache.find(i => String(i.id) === btn.dataset.id);
            if (item) openShopEditModal(item);
        });
    });

    tbody.querySelectorAll('.shop-delete-row-btn').forEach(btn => {
        btn.addEventListener('click', () => deleteShopItem(btn.dataset.id));
    });
}

function openShopEditModal(item) {
    document.getElementById('shop-edit-title').textContent = item ? '아이템 수정' : '아이템 추가';
    document.getElementById('shop-edit-id').value = item ? item.id : '';
    document.getElementById('shop-edit-item-key').value = item ? item.item_key : '';
    document.getElementById('shop-edit-name').value = item ? item.name : '';
    document.getElementById('shop-edit-description').value = item ? (item.description || '') : '';
    document.getElementById('shop-edit-price').value = item ? item.price : 0;
    document.getElementById('shop-edit-icon').value = item ? (item.icon || '') : '';
    document.getElementById('shop-edit-sort-order').value = item ? item.sort_order : 0;
    document.getElementById('shop-edit-is-active').checked = item ? !!item.is_active : true;

    document.getElementById('shop-edit-overlay').classList.remove('hidden');
}

function closeShopEditModal() {
    document.getElementById('shop-edit-overlay').classList.add('hidden');
}

async function submitShopEditForm(e) {
    e.preventDefault();

    const idRaw = document.getElementById('shop-edit-id').value;
    const payload = {
        p_id: idRaw ? Number(idRaw) : null,
        p_item_key: document.getElementById('shop-edit-item-key').value.trim(),
        p_name: document.getElementById('shop-edit-name').value.trim(),
        p_description: document.getElementById('shop-edit-description').value.trim() || null,
        p_price: Number(document.getElementById('shop-edit-price').value),
        p_icon: document.getElementById('shop-edit-icon').value.trim() || null,
        p_is_active: document.getElementById('shop-edit-is-active').checked,
        p_sort_order: Number(document.getElementById('shop-edit-sort-order').value) || 0
    };

    const { error } = await supabaseClient.rpc('admin_shop_upsert', payload);

    if (error) {
        console.error('상점 아이템 저장 오류:', error);
        alert('저장 중 오류가 발생했습니다: ' + (error.message || ''));
        return;
    }

    closeShopEditModal();
    loadShopItems();
}

async function deleteShopItem(id) {
    if (!confirm('이 아이템을 정말 삭제하시겠습니까? 되돌릴 수 없습니다.')) return;

    const { error } = await supabaseClient.rpc('admin_shop_delete', { p_id: Number(id) });

    if (error) {
        console.error('상점 아이템 삭제 오류:', error);
        alert('삭제 중 오류가 발생했습니다: ' + (error.message || ''));
        return;
    }

    loadShopItems();
}

// ==========================================================================
// 방제목 필터 (금지어) 관리
// ==========================================================================

function initFilterPanel() {
    const addBtn = document.getElementById('filter-word-add-btn');
    const input = document.getElementById('filter-word-input');

    addBtn.addEventListener('click', () => submitFilterWord());
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submitFilterWord();
    });
}

async function loadFilterWords() {
    const tbody = document.getElementById('filter-table-body');
    tbody.innerHTML = `<tr><td colspan="3" class="table-empty">불러오는 중...</td></tr>`;

    const { data, error } = await supabaseClient.rpc('admin_banned_words_list');

    if (error) {
        console.error('필터 단어 조회 오류:', error);
        tbody.innerHTML = `<tr><td colspan="3" class="table-empty">불러오지 못했습니다: ${escapeHtml(error.message || '')}</td></tr>`;
        return;
    }

    if (!data || data.length === 0) {
        tbody.innerHTML = `<tr><td colspan="3" class="table-empty">등록된 금지어가 없습니다.</td></tr>`;
        return;
    }

    tbody.innerHTML = '';
    data.forEach(row => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td>${escapeHtml(row.word)}</td>
            <td>${formatDate(row.created_at)}</td>
            <td><button class="danger-btn filter-delete-row-btn" data-id="${row.id}">삭제</button></td>
        `;
        tbody.appendChild(tr);
    });

    tbody.querySelectorAll('.filter-delete-row-btn').forEach(btn => {
        btn.addEventListener('click', () => deleteFilterWord(btn.dataset.id));
    });
}

async function submitFilterWord() {
    const input = document.getElementById('filter-word-input');
    const word = input.value.trim();

    if (!word) {
        alert('금지할 단어를 입력해주세요.');
        return;
    }

    const addBtn = document.getElementById('filter-word-add-btn');
    addBtn.disabled = true;

    const { error } = await supabaseClient.rpc('admin_banned_words_add', { p_word: word });

    addBtn.disabled = false;

    if (error) {
        console.error('필터 단어 추가 오류:', error);
        alert('추가 중 오류가 발생했습니다: ' + (error.message || ''));
        return;
    }

    input.value = '';
    loadFilterWords();
}

async function deleteFilterWord(id) {
    if (!confirm('이 금지어를 삭제하시겠습니까?')) return;

    const { error } = await supabaseClient.rpc('admin_banned_words_delete', { p_id: Number(id) });

    if (error) {
        console.error('필터 단어 삭제 오류:', error);
        alert('삭제 중 오류가 발생했습니다: ' + (error.message || ''));
        return;
    }

    loadFilterWords();
}

// ==========================================================================
// 경고 목록 / 밴 관리 (user_violation_status 기반)
//
// - 경고 목록: violation_count가 1~7인, 아직 정지되지 않은 유저
// - 밴 관리: suspended_until이 현재 시각보다 미래인, 현재 정지 중인 유저
// - 8회 누적 시 record_filter_violation이 자동으로 violation_count를 0으로
//   리셋하고 suspended_until을 채우기 때문에 두 목록은 서로 겹치지 않음
// ==========================================================================

function violationTypeLabel(type) {
    const map = {
        room_title: '방 제목',
        onlog: '온로그',
        board_post: '게시판',
        megaphone: '확성기'
    };
    return map[type] || type || '-';
}

function truncateText(text, maxLen) {
    if (!text) return '-';
    return text.length > maxLen ? text.slice(0, maxLen) + '…' : text;
}

// 여러 패널(유저/경고/밴)에서 공통으로 쓰는 페이지네이션 렌더러
function renderPaginationGeneric(containerId, totalCount, pageSize, currentPage, onPageChange) {
    const pagination = document.getElementById(containerId);
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    pagination.innerHTML = '';

    if (totalPages <= 1) return;

    const makeBtn = (label, page, opts = {}) => {
        const btn = document.createElement('button');
        btn.className = 'pagination-btn';
        btn.textContent = label;
        if (opts.active) btn.classList.add('active');
        if (opts.disabled) btn.disabled = true;
        if (!opts.disabled && !opts.active) {
            btn.addEventListener('click', () => onPageChange(page));
        }
        return btn;
    };

    const makeEllipsis = () => {
        const span = document.createElement('span');
        span.className = 'pagination-ellipsis';
        span.textContent = '…';
        return span;
    };

    pagination.appendChild(makeBtn('<', currentPage - 1, { disabled: currentPage <= 1 }));

    const windowSize = 5;
    let start = Math.max(1, currentPage - Math.floor(windowSize / 2));
    let end = Math.min(totalPages, start + windowSize - 1);
    start = Math.max(1, end - windowSize + 1);

    if (start > 1) {
        pagination.appendChild(makeBtn('1', 1));
        if (start > 2) pagination.appendChild(makeEllipsis());
    }

    for (let p = start; p <= end; p++) {
        pagination.appendChild(makeBtn(String(p), p, { active: p === currentPage }));
    }

    if (end < totalPages) {
        if (end < totalPages - 1) pagination.appendChild(makeEllipsis());
        pagination.appendChild(makeBtn(String(totalPages), totalPages));
    }

    pagination.appendChild(makeBtn('>', currentPage + 1, { disabled: currentPage >= totalPages }));
}

// ---------------- 경고 목록 ----------------

const WARNING_PAGE_SIZE = 20;
let currentWarningPage = 1;

async function loadWarningList(page) {
    currentWarningPage = page || 1;

    const tbody = document.getElementById('warning-table-body');
    const pagination = document.getElementById('warning-pagination');
    tbody.innerHTML = `<tr><td colspan="7" class="table-empty">불러오는 중...</td></tr>`;
    pagination.innerHTML = '';

    const { data, error } = await supabaseClient.rpc('admin_warning_list', {
        p_page: currentWarningPage,
        p_page_size: WARNING_PAGE_SIZE
    });

    if (error) {
        console.error('경고 목록 조회 오류:', error);
        tbody.innerHTML = `<tr><td colspan="7" class="table-empty">불러오지 못했습니다: ${escapeHtml(error.message || '')}</td></tr>`;
        return;
    }

    if (!data || data.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="table-empty">경고 상태인 유저가 없습니다.</td></tr>`;
        return;
    }

    const totalCount = Number(data[0]?.total_count ?? data.length);

    tbody.innerHTML = '';
    data.forEach(row => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td>${escapeHtml(row.nickname || '(미설정)')}</td>
            <td>${escapeHtml(row.email || '-')}</td>
            <td>${escapeHtml(violationTypeLabel(row.violation_type))}</td>
            <td>${formatNumber(row.violation_count)}</td>
            <td class="violation-text-cell" title="${escapeHtml(row.attempted_texts || '')}">${escapeHtml(truncateText(row.attempted_texts, 40))}</td>
            <td>${formatDate(row.updated_at)}</td>
            <td>
                <button class="mini-btn warning-reset-row-btn" data-user-id="${row.user_id}" data-type="${escapeHtml(row.violation_type)}">초기화</button>
                <button class="danger-btn warning-ban-row-btn" data-user-id="${row.user_id}" data-type="${escapeHtml(row.violation_type)}">밴하기</button>
            </td>
        `;
        tbody.appendChild(tr);
    });

    tbody.querySelectorAll('.warning-reset-row-btn').forEach(btn => {
        btn.addEventListener('click', () => resetWarning(btn.dataset.userId, btn.dataset.type));
    });

    tbody.querySelectorAll('.warning-ban-row-btn').forEach(btn => {
        btn.addEventListener('click', () => banUserFromWarning(btn.dataset.userId, btn.dataset.type));
    });

    renderPaginationGeneric('warning-pagination', totalCount, WARNING_PAGE_SIZE, currentWarningPage, (p) => loadWarningList(p));
}

async function resetWarning(userId, violationType) {
    if (!confirm('이 유저의 경고 횟수를 0으로 초기화하시겠습니까?')) return;

    const { error } = await supabaseClient.rpc('admin_warning_reset', {
        p_user_id: userId,
        p_violation_type: violationType
    });

    if (error) {
        console.error('경고 초기화 오류:', error);
        alert('초기화 중 오류가 발생했습니다: ' + (error.message || ''));
        return;
    }

    loadWarningList(currentWarningPage);
}

async function banUserFromWarning(userId, violationType) {
    const input = prompt('며칠간 정지시킬까요? (숫자 입력, 예: 2)', '2');
    if (input === null) return;

    const days = parseInt(input, 10);
    if (isNaN(days) || days < 1 || days > 365) {
        alert('1~365 사이의 숫자를 입력해주세요.');
        return;
    }

    if (!confirm(`${days}일간 정지 처리하시겠습니까?`)) return;

    const { error } = await supabaseClient.rpc('admin_ban_user', {
        p_user_id: userId,
        p_violation_type: violationType,
        p_days: days,
        p_reason: null
    });

    if (error) {
        console.error('수동 정지 처리 오류:', error);
        alert('정지 처리 중 오류가 발생했습니다: ' + (error.message || ''));
        return;
    }

    loadWarningList(currentWarningPage);
}

// ---------------- 밴 관리 ----------------

const BAN_PAGE_SIZE = 20;
let currentBanPage = 1;

async function loadBanList(page) {
    currentBanPage = page || 1;

    const tbody = document.getElementById('ban-table-body');
    const pagination = document.getElementById('ban-pagination');
    tbody.innerHTML = `<tr><td colspan="7" class="table-empty">불러오는 중...</td></tr>`;
    pagination.innerHTML = '';

    const { data, error } = await supabaseClient.rpc('admin_ban_list', {
        p_page: currentBanPage,
        p_page_size: BAN_PAGE_SIZE
    });

    if (error) {
        console.error('밴 목록 조회 오류:', error);
        tbody.innerHTML = `<tr><td colspan="7" class="table-empty">불러오지 못했습니다: ${escapeHtml(error.message || '')}</td></tr>`;
        return;
    }

    if (!data || data.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="table-empty">현재 정지 중인 유저가 없습니다.</td></tr>`;
        return;
    }

    const totalCount = Number(data[0]?.total_count ?? data.length);

    tbody.innerHTML = '';
    data.forEach(row => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td>${escapeHtml(row.nickname || '(미설정)')}</td>
            <td>${escapeHtml(row.email || '-')}</td>
            <td>${escapeHtml(violationTypeLabel(row.violation_type))}</td>
            <td>${formatDate(row.suspended_until)}</td>
            <td class="violation-text-cell" title="${escapeHtml(row.attempted_texts || '')}">${escapeHtml(truncateText(row.attempted_texts, 40))}</td>
            <td>${formatDate(row.updated_at)}</td>
            <td>
                <button class="mini-btn ban-edit-row-btn" data-user-id="${row.user_id}" data-type="${escapeHtml(row.violation_type)}">기간 수정</button>
                <button class="danger-btn ban-lift-row-btn" data-user-id="${row.user_id}" data-type="${escapeHtml(row.violation_type)}">해제</button>
            </td>
        `;
        tbody.appendChild(tr);
    });

    tbody.querySelectorAll('.ban-lift-row-btn').forEach(btn => {
        btn.addEventListener('click', () => liftBan(btn.dataset.userId, btn.dataset.type));
    });

    tbody.querySelectorAll('.ban-edit-row-btn').forEach(btn => {
        btn.addEventListener('click', () => editBanDuration(btn.dataset.userId, btn.dataset.type));
    });

    renderPaginationGeneric('ban-pagination', totalCount, BAN_PAGE_SIZE, currentBanPage, (p) => loadBanList(p));
}

async function liftBan(userId, violationType) {
    if (!confirm('이 유저의 정지를 지금 해제하시겠습니까?')) return;

    const { error } = await supabaseClient.rpc('admin_ban_lift', {
        p_user_id: userId,
        p_violation_type: violationType
    });

    if (error) {
        console.error('정지 해제 오류:', error);
        alert('해제 중 오류가 발생했습니다: ' + (error.message || ''));
        return;
    }

    loadBanList(currentBanPage);
}

async function editBanDuration(userId, violationType) {
    const input = prompt('오늘부터 며칠간 정지시킬까요? (숫자 입력, 예: 2)', '2');
    if (input === null) return;

    const days = parseInt(input, 10);
    if (isNaN(days) || days < 1 || days > 365) {
        alert('1~365 사이의 숫자를 입력해주세요.');
        return;
    }

    const { error } = await supabaseClient.rpc('admin_ban_user', {
        p_user_id: userId,
        p_violation_type: violationType,
        p_days: days,
        p_reason: null
    });

    if (error) {
        console.error('정지 기간 수정 오류:', error);
        alert('수정 중 오류가 발생했습니다: ' + (error.message || ''));
        return;
    }

    loadBanList(currentBanPage);
}
