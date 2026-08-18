// ==========================================================================
// 게시판 클라이언트 상태
// ==========================================================================
const boardState = {
    posts: [],
    currentPost: null,      // 상세 화면에 열려있는 게시글 (수정 시에도 사용)
    editingPostId: null,    // 글쓰기 폼이 "수정 모드"일 때만 값이 들어감 (null이면 새 글 작성)
    selectedImageFile: null,   // 글쓰기 폼에서 새로 선택한 이미지 파일
    removeExistingImage: false, // 수정 화면에서 "기존 이미지 삭제"를 눌렀는지 여부
    currentPage: 1,
    totalCount: 0
};

const BOARD_PAGE_SIZE = 20;

// 목록 카드 메타 정보(작성자/시간/조회/좋아요/댓글)에 쓰이는 아이콘 SVG
// (이모티콘 대신 사용 - 폰트/OS별로 이모티콘 모양이 달라지는 문제도 함께 해결됨)
const ICON_USER = '<svg class="meta-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21a8 8 0 0 0-16 0"/><circle cx="12" cy="7" r="4"/></svg>';
const ICON_CLOCK = '<svg class="meta-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
const ICON_EYE = '<svg class="meta-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
const ICON_THUMBS_UP = '<svg class="meta-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H7a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h1.76a2 2 0 0 0 1.79-1.11L13 2a1.63 1.63 0 0 1 3 1.88Z"/></svg>';
const ICON_MESSAGE = '<svg class="meta-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>';

window.addEventListener('DOMContentLoaded', () => {
    if (document.getElementById('board-posts-tbody')) {
        loadBoardList();
    }
});

/* ==========================================================================
   상태 전환 공통 유틸 (목록 / 글쓰기 / 상세 3개 화면을 서로 전환)
   ========================================================================== */
function switchBoardState(showId) {
    ['board-list-state', 'board-write-state', 'board-detail-state'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        if (id === showId) el.classList.remove('hidden');
        else el.classList.add('hidden');
    });
}

/* ==========================================================================
   게시글 목록
   ========================================================================== */
async function loadBoardList(page = 1) {
    const listEl = document.getElementById('board-posts-tbody');
    const paginationEl = document.getElementById('board-pagination');
    if (listEl) listEl.innerHTML = `<div class="board-empty-row">불러오는 중...</div>`;
    if (paginationEl) paginationEl.innerHTML = '';

    boardState.currentPage = page;

    const result = await fetchBoardPosts(page, BOARD_PAGE_SIZE);
    boardState.posts = result?.posts ?? [];
    boardState.totalCount = result?.totalCount ?? boardState.posts.length;

    renderBoardList();
    renderBoardPagination();
}

function renderBoardList() {
    const listEl = document.getElementById('board-posts-tbody');
    if (!listEl) return;
    listEl.innerHTML = '';

    if (boardState.posts.length === 0) {
        listEl.innerHTML = `<div class="board-empty-row">아직 게시글이 없습니다. 첫 글을 남겨보세요!</div>`;
        return;
    }

    boardState.posts.forEach(p => {
        const card = document.createElement('div');
        card.className = 'board-post-card';
        card.onclick = () => viewPost(p.id);

        const dateLabel = formatBoardDate(p.created_at);

        card.innerHTML = `
            <div class="post-card-title">${escapeHtml(p.title)}</div>
            <div class="post-card-meta">
                <span class="meta-item meta-author">${ICON_USER} ${escapeHtml(p.author_name)}</span>
                <div class="meta-item-group">
                    <span class="meta-item">${ICON_CLOCK} ${dateLabel}</span>
                    <span class="meta-item">${ICON_EYE} ${p.view_count}</span>
                    <span class="meta-item">${ICON_THUMBS_UP} ${p.like_count}</span>
                    <span class="meta-item">${ICON_MESSAGE} ${p.comment_count}</span>
                </div>
            </div>
        `;
        listEl.appendChild(card);
    });
}

function renderBoardPagination() {
    const pagination = document.getElementById('board-pagination');
    if (!pagination) return;

    const totalPages = Math.max(1, Math.ceil(boardState.totalCount / BOARD_PAGE_SIZE));
    pagination.innerHTML = '';

    const currentPage = boardState.currentPage;

    const makeBtn = (label, page, opts = {}) => {
        const btn = document.createElement('button');
        btn.className = 'pagination-btn';
        btn.textContent = label;
        if (opts.active) btn.classList.add('active');
        if (opts.disabled) btn.disabled = true;
        if (!opts.disabled && !opts.active) {
            btn.addEventListener('click', () => loadBoardList(page));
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
    pagination.appendChild(makeBtn('<', currentPage - 1, { disabled: currentPage <= 1 }));

    // 현재 페이지를 중심으로 한 윈도우 (최대 5개)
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

    // 다음 버튼
    pagination.appendChild(makeBtn('>', currentPage + 1, { disabled: currentPage >= totalPages }));
}

function formatBoardDate(iso) {
    const d = new Date(iso);
    return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

function escapeHtml(str) {
    const div = document.createElement('div');
    div.innerText = str ?? '';
    return div.innerHTML;
}

/* ==========================================================================
   글쓰기 폼 (새 글 작성 / 기존 글 수정 겸용)
   ========================================================================== */
async function showWriteForm(editPost = null) {
    const { data: { session } } = await supabaseClient.auth.getSession();

    if (!session) {
        alert('게시글을 작성하려면 로그인이 필요합니다.');
        window.location.href = '/login.html';
        return;
    }

    const formTitleEl = document.getElementById('board-write-title-label');
    const submitBtn = document.getElementById('board-submit-btn');

    boardState.selectedImageFile = null;
    boardState.removeExistingImage = false;

    if (editPost) {
        // 수정 모드
        boardState.editingPostId = editPost.id;
        document.getElementById('post-title').value = editPost.title;
        document.getElementById('post-content').value = editPost.content;
        if (formTitleEl) formTitleEl.innerText = '✏️ 게시글 수정';
        if (submitBtn) submitBtn.innerText = '수정 완료';
        renderImagePreview(editPost.image_url);
    } else {
        // 새 글 작성 모드
        boardState.editingPostId = null;
        document.getElementById('post-title').value = '';
        document.getElementById('post-content').value = '';
        if (formTitleEl) formTitleEl.innerText = '✏️ 새로운 게시글 작성';
        if (submitBtn) submitBtn.innerText = '등록하기';
        renderImagePreview(null);
    }

    const fileInput = document.getElementById('post-image-input');
    if (fileInput) fileInput.value = '';

    switchBoardState('board-write-state');
    const writeContainer = document.querySelector('#board-write-state .write-form-container');
    if (writeContainer) writeContainer.scrollTop = 0;
}

function hideWriteForm() {
    // 수정하다가 취소한 경우엔 상세 화면으로, 새 글 작성 중 취소면 목록으로
    if (boardState.editingPostId && boardState.currentPost) {
        switchBoardState('board-detail-state');
    } else {
        switchBoardState('board-list-state');
    }

    document.getElementById('post-title').value = '';
    document.getElementById('post-content').value = '';
    boardState.editingPostId = null;
    boardState.selectedImageFile = null;
    boardState.removeExistingImage = false;
    renderImagePreview(null);
}

// 파일 선택 시 미리보기 렌더링용 핸들러 (board.html의 input onchange에서 연결)
function onBoardImageSelected(inputEl) {
    const file = inputEl.files && inputEl.files[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
        alert('이미지 파일만 업로드할 수 있습니다.');
        inputEl.value = '';
        return;
    }
    if (file.size > 5 * 1024 * 1024) {
        alert('이미지 용량은 5MB 이하로 올려주세요.');
        inputEl.value = '';
        return;
    }

    boardState.selectedImageFile = file;
    boardState.removeExistingImage = false;

    const reader = new FileReader();
    reader.onload = (e) => renderImagePreview(e.target.result);
    reader.readAsDataURL(file);
}

function removeSelectedImage() {
    boardState.selectedImageFile = null;
    boardState.removeExistingImage = true;
    const fileInput = document.getElementById('post-image-input');
    if (fileInput) fileInput.value = '';
    renderImagePreview(null);
}

function renderImagePreview(url) {
    const wrap = document.getElementById('board-image-preview-wrap');
    if (!wrap) return;

    if (url) {
        wrap.innerHTML = `
            <img src="${url}" class="board-image-preview" alt="미리보기">
            <button type="button" class="remove-image-btn" onclick="removeSelectedImage()">이미지 삭제</button>
        `;
    } else {
        wrap.innerHTML = '';
    }
}

// [참고] 필터링 위반 에러(SUSPENDED / WARN5) 공통 처리 함수(handleFilterViolationError)는
// 이제 supabase-client.js에 공용으로 정의되어 있음 (온로그/방 만들기와 동일 로직 재사용).

async function submitPost() {
    const { data: { session } } = await supabaseClient.auth.getSession();
    if (!session) {
        alert('세션이 만료되었습니다. 다시 로그인해 주세요.');
        window.location.href = '/login.html';
        return;
    }

    const title = document.getElementById('post-title').value.trim();
    const content = document.getElementById('post-content').value.trim();

    if (!title) {
        alert('제목을 입력해 주세요.');
        return;
    }
    if (title.length > 50) {
        alert('제목은 최대 50자까지 입력할 수 있습니다.');
        return;
    }
    if (!content) {
        alert('내용을 입력해 주세요.');
        return;
    }

    // 실제로 저장하기 전에 먼저 금지어/위반 횟수부터 확인 (제목 -> 내용 순)
    // (여기서 위반이 기록되어야 5회/8회 카운트가 정상적으로 쌓임)
    const titleViolation = await checkFilterViolation('board_post', title);
    if (titleViolation.blocked) {
        alert(titleViolation.message || '게시글에 사용할 수 없는 단어가 포함되어 있습니다.');
        return;
    }
    const contentViolation = await checkFilterViolation('board_post', content);
    if (contentViolation.blocked) {
        alert(contentViolation.message || '게시글에 사용할 수 없는 단어가 포함되어 있습니다.');
        return;
    }

    const submitBtn = document.getElementById('board-submit-btn');
    if (submitBtn) submitBtn.disabled = true;

    try {
        // 새 이미지를 선택했으면 먼저 업로드
        let uploadedUrl = null;
        if (boardState.selectedImageFile) {
            try {
                uploadedUrl = await uploadBoardImage(boardState.selectedImageFile);
            } catch (err) {
                alert(err.message || '이미지 업로드에 실패했습니다.');
                return;
            }
        }

        if (boardState.editingPostId) {
            const result = await updateBoardPost(
                boardState.editingPostId,
                title,
                content,
                uploadedUrl,
                boardState.removeExistingImage
            );
            if (result.error) {
                alert(result.error);
                return;
            }
            boardState.currentPost = result.data;
            resetWriteFormFlags();
            switchBoardState('board-detail-state');
            renderPostDetail();
            await loadBoardList();
        } else {
            const result = await createBoardPost(title, content, uploadedUrl);
            if (result.error) {
                alert(result.error);
                return;
            }
            resetWriteFormFlags();
            document.getElementById('post-title').value = '';
            document.getElementById('post-content').value = '';
            await loadBoardList();
            switchBoardState('board-list-state');
        }
    } finally {
        if (submitBtn) submitBtn.disabled = false;
    }
}

function resetWriteFormFlags() {
    boardState.editingPostId = null;
    boardState.selectedImageFile = null;
    boardState.removeExistingImage = false;
}

/* ==========================================================================
   게시글 삭제
   ========================================================================== */
async function deleteCurrentPost() {
    if (!boardState.currentPost) return;
    if (!confirm('정말 이 게시글을 삭제하시겠습니까? 댓글도 함께 삭제됩니다.')) return;

    const result = await deleteBoardPost(boardState.currentPost.id);
    if (result.error) {
        alert(result.error);
        return;
    }

    boardState.currentPost = null;
    await loadBoardList();
    switchBoardState('board-list-state');
}

/* ==========================================================================
   게시글 상세 보기
   ========================================================================== */
async function viewPost(postId) {
    const post = await fetchBoardPostDetail(postId);
    if (!post) {
        alert('게시글을 찾을 수 없습니다. 삭제되었을 수 있습니다.');
        await loadBoardList();
        return;
    }

    // 조회수 증가 (로그인 사용자당 1회만 서버에서 카운트됨)
    const newViewCount = await incrementPostView(postId);
    if (newViewCount !== null) post.view_count = newViewCount;

    const myReaction = await fetchMyPostReaction(postId);
    boardState.currentPost = post;
    boardState.currentPost.my_reaction = myReaction;

    switchBoardState('board-detail-state');
    const detailContainer = document.querySelector('#board-detail-state .board-detail-container');
    if (detailContainer) detailContainer.scrollTop = 0;
    renderPostDetail();
    await loadAndRenderComments(postId);
}

function backToBoardList() {
    boardState.currentPost = null;
    switchBoardState('board-list-state');
    loadBoardList(boardState.currentPage);
}

function renderPostDetail() {
    const post = boardState.currentPost;
    if (!post) return;

    document.getElementById('board-detail-title').innerText = post.title;
    document.getElementById('board-detail-author').innerText = post.author_name;
    document.getElementById('board-detail-date').innerText = new Date(post.created_at).toLocaleString('ko-KR');
    document.getElementById('board-detail-views').innerText = post.view_count;
    document.getElementById('board-detail-content').innerText = post.content;

    const imgWrap = document.getElementById('board-detail-image-wrap');
    if (post.image_url) {
        imgWrap.innerHTML = `<img src="${post.image_url}" class="board-detail-image" alt="게시글 이미지">`;
        imgWrap.classList.remove('hidden');
    } else {
        imgWrap.innerHTML = '';
        imgWrap.classList.add('hidden');
    }

    // 본인 글일 때만 수정/삭제 버튼 노출
    const isOwner = isLoggedIn() && post.author_id === getCachedSenderId();
    document.getElementById('board-owner-actions').classList.toggle('hidden', !isOwner);

    renderReactionButtons();
}

function renderReactionButtons() {
    const post = boardState.currentPost;
    if (!post) return;

    const likeBtn = document.getElementById('board-like-btn');
    const dislikeBtn = document.getElementById('board-dislike-btn');

    document.getElementById('board-like-count').textContent = post.like_count;
    document.getElementById('board-dislike-count').textContent = post.dislike_count;

    likeBtn.classList.toggle('reaction-active', post.my_reaction === 'like');
    dislikeBtn.classList.toggle('reaction-active', post.my_reaction === 'dislike');
}

async function handleReaction(type) {
    if (!isLoggedIn()) {
        alert('로그인 후 이용해주세요.');
        window.location.href = '/login.html';
        return;
    }
    if (!boardState.currentPost) return;

    const result = await reactToBoardPost(boardState.currentPost.id, type);
    if (!result) {
        alert('처리 중 문제가 발생했습니다. 잠시 후 다시 시도해주세요.');
        return;
    }

    boardState.currentPost.like_count = result.like_count;
    boardState.currentPost.dislike_count = result.dislike_count;
    boardState.currentPost.my_reaction = result.my_reaction;
    renderReactionButtons();
}

/* ==========================================================================
   댓글 (비밀 댓글 포함)
   ========================================================================== */
async function loadAndRenderComments(postId) {
    const list = await fetchBoardComments(postId);
    renderCommentList(list);
}

function renderCommentList(comments) {
    const wrap = document.getElementById('board-comment-list');
    if (!wrap) return;
    wrap.innerHTML = '';

    document.getElementById('board-comment-count').innerText = boardState.currentPost?.comment_count ?? comments.length;

    if (comments.length === 0) {
        wrap.innerHTML = `<div class="comment-empty">첫 댓글을 남겨보세요.</div>`;
        return;
    }

    const myId = getCachedSenderId();

    comments.forEach(c => {
        const isMine = c.author_id === myId;
        const div = document.createElement('div');
        div.className = 'board-comment-item';

        const contentHtml = c.is_locked
            ? `<div class="comment-content comment-locked">🔒 비밀 댓글입니다</div>`
            : `<div class="comment-content">${escapeHtml(c.content)}</div>`;

        div.innerHTML = `
            <div class="comment-top-row">
                <span class="comment-author">${escapeHtml(c.author_name)}${c.is_secret ? ' <span class="secret-badge">🔒 비밀</span>' : ''}</span>
                <div class="comment-top-right">
                    <span class="comment-date">${new Date(c.created_at).toLocaleString('ko-KR')}</span>
                    ${isMine ? `<button class="comment-delete-btn" onclick="removeComment(${c.id})">삭제</button>` : ''}
                </div>
            </div>
            ${contentHtml}
        `;
        wrap.appendChild(div);
    });
}

async function submitComment() {
    if (!isLoggedIn()) {
        alert('댓글을 작성하려면 로그인이 필요합니다.');
        window.location.href = '/login.html';
        return;
    }
    if (!boardState.currentPost) return;

    const input = document.getElementById('board-comment-input');
    const secretCheckbox = document.getElementById('board-comment-secret');
    const anonCheckbox = document.getElementById('board-comment-anonymous');
    const content = input.value.trim();

    if (!content) {
        alert('댓글 내용을 입력해 주세요.');
        return;
    }

    const result = await createBoardComment(boardState.currentPost.id, content, secretCheckbox.checked, anonCheckbox.checked);
    if (result.error) {
        alert(result.error);
        return;
    }

    input.value = '';
    secretCheckbox.checked = false;
    anonCheckbox.checked = false;

    boardState.currentPost.comment_count += 1;
    await loadAndRenderComments(boardState.currentPost.id);
}

async function removeComment(commentId) {
    if (!confirm('댓글을 삭제하시겠습니까?')) return;

    const result = await deleteBoardComment(commentId);
    if (result.error) {
        alert(result.error);
        return;
    }

    if (boardState.currentPost) {
        boardState.currentPost.comment_count = Math.max(0, boardState.currentPost.comment_count - 1);
        await loadAndRenderComments(boardState.currentPost.id);
    }
}
