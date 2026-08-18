// ==========================================================================
// [변경] 이미지 업로드는 supabase-client.js의 uploadLogImage()를 통해
// Supabase Storage(post-images 버킷)에 직접 업로드됨 (imgbb 더 이상 사용 안 함).
//
// [변경] 피드를 한 번에 다 불러오지 않고 20개씩 페이지네이션.
// 스크롤이 바닥에 닿으면(IntersectionObserver) 다음 20개를 이어서 불러옴.
// (offset이 아니라 마지막으로 받은 글의 created_at을 커서로 써서 다음 페이지를
//  가져오므로, 게시물이 아무리 쌓여도 매번 전체를 다시 훑지 않음)
// ==========================================================================

const LOG_PAGE_SIZE = 20;

// 지금까지 불러온 전체 목록 (스크롤 내려서 더 불러오면 여기 계속 쌓임)
let logFeedCache = [];
// 다음 페이지가 더 있는지 여부 (마지막 페이지에서 PAGE_SIZE보다 적게 왔으면 false)
let hasMoreLogs = true;
// 로딩 중 중복 호출 방지
let isLoadingMore = false;
// IntersectionObserver 중복 생성 방지
let feedObserverAttached = false;

// 현재 선택된 원본 이미지 파일 (Supabase Storage 업로드용)
let currentImageFile = null;
// 선택 직후 화면에 즉시 보여줄 로컬 미리보기용 base64 (업로드와는 무관, 표시 전용)
let currentUploadedImage = null;

// 2. 페이지 로드시 실행할 초기화 함수
document.addEventListener("DOMContentLoaded", () => {
    // 온로그 네비게이션 활성화 (회색 표시)
    const activeTab = document.getElementById("tab-onlog");
    if (activeTab) activeTab.classList.add("active-tab");

    // 피드 목록 초기 로딩 (첫 페이지 20개)
    loadOnLogFeed();
});

// [변경] 첫 페이지(20개)만 불러오고, 무한 스크롤 감지도 함께 세팅
async function loadOnLogFeed() {
    logFeedCache = await fetchOnLogs(null, LOG_PAGE_SIZE); // supabase-client.js
    hasMoreLogs = logFeedCache.length === LOG_PAGE_SIZE;

    renderInitialLogs(logFeedCache);
    updateFeedStatus();
    setupInfiniteScroll();
}

// [추가] 스크롤이 피드 하단 근처에 닿으면 다음 페이지를 불러옴
async function loadMoreLogs() {
    if (isLoadingMore || !hasMoreLogs) return;
    isLoadingMore = true;
    updateFeedStatus();

    const lastLog = logFeedCache[logFeedCache.length - 1];
    const cursor = lastLog ? lastLog.created_at : null;

    const nextPage = await fetchOnLogs(cursor, LOG_PAGE_SIZE); // supabase-client.js

    logFeedCache = logFeedCache.concat(nextPage);
    hasMoreLogs = nextPage.length === LOG_PAGE_SIZE;

    appendLogCards(nextPage);

    isLoadingMore = false;
    updateFeedStatus();
}

// [추가] 피드 리스트 맨 아래 "감지용 sentinel"이 화면에 보이면 다음 페이지 로딩 트리거
function setupInfiniteScroll() {
    if (feedObserverAttached) return; // 중복 세팅 방지

    const sentinel = document.getElementById("log-feed-sentinel");
    const scrollRoot = document.querySelector(".stage-content"); // 실제 스크롤이 일어나는 컨테이너
    if (!sentinel || !scrollRoot) return;

    const observer = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                loadMoreLogs();
            }
        });
    }, {
        root: scrollRoot,
        rootMargin: "200px" // 바닥에 닿기 200px 전에 미리 불러오기 시작
    });

    observer.observe(sentinel);
    feedObserverAttached = true;
}

// [추가] 로딩중 / 더 이상 없음 상태 텍스트 갱신
function updateFeedStatus() {
    const statusEl = document.getElementById("log-feed-status");
    if (!statusEl) return;

    if (isLoadingMore) {
        statusEl.textContent = "불러오는 중...";
    } else if (!hasMoreLogs && logFeedCache.length > 0) {
        statusEl.textContent = "모든 게시물을 다 불러왔어요";
    } else {
        statusEl.textContent = "";
    }
}

// 성별 코드를 화면에 보여줄 라벨로 변환
function genderLabel(gender) {
    if (gender === "male") return "남성";
    if (gender === "female") return "여성";
    return null;
}

// [보안] 사용자 입력(닉네임/글 내용)을 innerHTML에 그대로 꽂으면 저장형 XSS가 발생함
// (예: 내용에 <img src=x onerror=...> 를 올리면 피드를 보는 모든 사람 브라우저에서 실행됨)
// board-logic.js와 동일한 방식으로 텍스트를 HTML-safe 문자열로 변환
function escapeHtml(str) {
    const div = document.createElement('div');
    div.innerText = str ?? '';
    return div.innerHTML;
}

// 닉네임 옆에 붙일 "나이 · 성별" 텍스트 조각 생성 (둘 다 없으면 빈 문자열)
function buildAuthorMetaHtml(log) {
    const parts = [];
    if (log.age) parts.push(`${log.age}세`);

    const gLabel = genderLabel(log.gender);
    if (gLabel) parts.push(gLabel);

    if (parts.length === 0) return "";
    return `<span class="log-author-meta">${parts.join(" · ")}</span>`;
}

// DB의 created_at(timestamptz)을 "방금 전 / n분 전 / n시간 전" 같은 상대 시간 텍스트로 변환
function formatRelativeTime(isoString) {
    if (!isoString) return "";

    const diffMs = Date.now() - new Date(isoString).getTime();
    const diffMin = Math.floor(diffMs / 60000);

    if (diffMin < 1) return "방금 전";
    if (diffMin < 60) return `${diffMin}분 전`;

    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour}시간 전`;

    const diffDay = Math.floor(diffHour / 24);
    return `${diffDay}일 전`;
}

// [추가] log 데이터 하나를 카드 DOM 엘리먼트로 변환 (렌더링 공통 로직)
// [보안 수정] author/content는 escapeHtml을 거치고, image_url은 문자열 삽입이 아니라
// DOM 프로퍼티(img.src)로 직접 설정해서 따옴표 이탈(속성 주입)까지 원천 차단함
function createLogCardElement(log) {
    const card = document.createElement("div");
    card.className = "log-card";

    card.innerHTML = `
        <div class="log-card-header">
            <div class="log-author-group">
                <span class="log-author">${escapeHtml(log.author)}</span>
                ${buildAuthorMetaHtml(log)}
            </div>
            <span class="log-date">${formatRelativeTime(log.created_at)}</span>
        </div>
        <div class="log-card-body">
            <p class="log-text">${escapeHtml(log.content)}</p>
        </div>
    `;

    // 이미지가 있을 때만 안전하게 추가 (문자열 조합 대신 DOM API 사용)
    if (log.image_url) {
        const imageBox = document.createElement("div");
        imageBox.className = "log-image-box";

        const img = document.createElement("img");
        img.src = log.image_url; // 프로퍼티 대입이므로 HTML/속성 파싱을 안 타서 주입 불가능
        img.alt = "포스트 이미지";

        imageBox.appendChild(img);
        card.querySelector(".log-card-body").appendChild(imageBox);
    }

    return card;
}

// 3. 최초 로딩: 리스트를 비우고 첫 페이지를 그림
function renderInitialLogs(logs) {
    const feedList = document.getElementById("log-feed-list");
    if (!feedList) return;

    feedList.innerHTML = "";
    logs.forEach(log => feedList.appendChild(createLogCardElement(log)));
}

// [추가] 무한 스크롤로 불러온 다음 페이지를 기존 리스트 "뒤"에 이어붙임
// (매번 전체를 다시 그리지 않아서 게시물이 늘어나도 가벼움)
function appendLogCards(logs) {
    const feedList = document.getElementById("log-feed-list");
    if (!feedList) return;

    logs.forEach(log => feedList.appendChild(createLogCardElement(log)));
}

// [추가] 새로 작성한 글 하나를 리스트 "맨 앞"에 끼워넣음 (전체 재렌더링 없이)
function prependLogCard(log) {
    const feedList = document.getElementById("log-feed-list");
    if (!feedList) return;

    feedList.insertBefore(createLogCardElement(log), feedList.firstChild);
}

// 4. 이미지 선택 시 미리보기 처리 함수
function previewImage(event) {
    const input = event.target;
    const previewWrapper = document.getElementById("image-preview-wrapper");
    const previewImg = document.getElementById("image-preview");

    if (input.files && input.files[0]) {
        currentImageFile = input.files[0]; // 실제 업로드는 이 파일로 진행

        const reader = new FileReader();
        reader.onload = function(e) {
            currentUploadedImage = e.target.result; // 미리보기 전용 base64
            previewImg.src = currentUploadedImage;
            previewWrapper.classList.remove("hidden");
        }
        reader.readAsDataURL(currentImageFile);
    }
}

// 5. 미리보기 이미지 취소/삭제 함수
function removePreviewImage() {
    const input = document.getElementById("log-image-input");
    const previewWrapper = document.getElementById("image-preview-wrapper");
    const previewImg = document.getElementById("image-preview");

    input.value = "";
    currentImageFile = null;
    currentUploadedImage = null;
    previewImg.src = "";
    previewWrapper.classList.add("hidden");
}

// [참고] 필터링 위반 에러(SUSPENDED / WARN5) 공통 처리 함수(handleFilterViolationError)는
// 이제 supabase-client.js에 공용으로 정의되어 있음 (방 만들기/게시판과 동일 로직 재사용).

// 6. 새로운 로그 등록 처리 함수
async function submitLog() {
    // 현재 로그인 유저 및 세션 상태 검사
    const { data: { session } } = await supabaseClient.auth.getSession();
    if (!session) {
        alert("온로그에 기록을 남기시려면 로그인이 필요합니다!");
        window.location.href = '/login.html';
        return;
    }

    const contentInput = document.getElementById("log-content-input");
    const contentText = contentInput.value.trim();

    if (!contentText) {
        alert("내용을 입력해주세요!");
        return;
    }

    // 실제로 등록하기 전에 먼저 금지어/위반 횟수부터 확인
    // (여기서 위반이 기록되어야 5회/8회 카운트가 정상적으로 쌓임)
    const violation = await checkFilterViolation('onlog', contentText);
    if (violation.blocked) {
        alert(violation.message || '내용에 사용할 수 없는 단어가 포함되어 있습니다.');
        return;
    }

    const submitBtn = document.querySelector(".submit-log-btn");
    let uploadedImageUrl = null;

    if (currentImageFile) {
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerText = "업로드 중...";
        }

        try {
            uploadedImageUrl = await uploadLogImage(currentImageFile); // supabase-client.js
        } catch (err) {
            console.error("이미지 업로드 오류:", err);
            alert(err.message || "이미지 업로드 중 문제가 발생했습니다. 잠시 후 다시 시도해주세요.");
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerText = "올리기";
            }
            return;
        }
    }

    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerText = "등록 중...";
    }

    // author/age/gender는 클라이언트가 정하지 않음.
    // create_log RPC 내부에서 현재 로그인 유저의 profiles(+ 카카오 메타데이터)를
    // 기준으로 서버가 직접 채워서 저장함 (스푸핑 방지).
    const result = await createOnLogRemote(contentText, uploadedImageUrl);

    if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerText = "올리기";
    }

    if (result.error) {
        alert(result.error);
        return;
    }

    // [변경] 전체 재렌더링 대신, 새 글만 캐시/화면 맨 앞에 끼워넣음
    logFeedCache.unshift(result.data);
    prependLogCard(result.data);

    // 입력 폼 초기화
    contentInput.value = "";
    removePreviewImage();
}
