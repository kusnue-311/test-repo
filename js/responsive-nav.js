/* ==========================================================================
   반응형 네비게이션 / 좌우 드로어(사이드바) 공통 스크립트
   - index.html, rand-chat.html, on-log.html, board.html, shop.html 등
     동일한 3분할 레이아웃(app-navbar + stage-sidebar-left/right)을 쓰는
     모든 페이지에 공통으로 포함시켜 사용
   ========================================================================== */

const MOBILE_BREAKPOINT = 860; // navbar-style.css / main-style.css의 모바일 분기점과 동일하게 유지

/* ==========================================================================
   --navbar-height CSS 변수를 항상 실측값으로 유지
   - 모바일에서는 navbar가 2줄(로고줄+탭줄)이라 높이가 60px 고정이 아님
   - 드로어 열 때만 재던 걸(toggleMobileDrawer 내부) 전역 변수로 옮겨서
     채팅 오버레이(main-style.css의 .channel-chat-overlay) 같은 다른 요소들도
     var(--navbar-height, 60px)로 항상 정확한 값을 참조할 수 있게 함
   ========================================================================== */
function syncNavbarHeightVar() {
    const navbar = document.querySelector('.app-navbar');
    if (!navbar) return;
    document.documentElement.style.setProperty('--navbar-height', navbar.offsetHeight + 'px');
}

// 최초 로드 시 1회 측정 (폰트/로그인 상태 반영 후 값이 흔들릴 수 있어 다음 프레임에 한번 더 보정)
syncNavbarHeightVar();
window.addEventListener('load', syncNavbarHeightVar);
requestAnimationFrame(syncNavbarHeightVar);

// 화면 회전/리사이즈로 navbar가 1줄<->2줄로 바뀔 때마다 갱신
window.addEventListener('resize', syncNavbarHeightVar);

// 로그인/로그아웃 등으로 navbar 내부 콘텐츠(우측 버튼 크기 등)가 바뀌어
// 줄바꿈 여부 자체가 달라지는 경우까지 감지 (리사이즈 없이도 발생 가능)
if (window.ResizeObserver) {
    const navbarEl = document.querySelector('.app-navbar');
    if (navbarEl) {
        new ResizeObserver(syncNavbarHeightVar).observe(navbarEl);
    }
}

function toggleMobileDrawer(side) {
    const targetId = side === 'left' ? 'sidebar-left' : 'sidebar-right';
    const sidebar = document.getElementById(targetId);
    const backdrop = document.getElementById('mobile-drawer-backdrop');
    if (!sidebar) return;

    const alreadyOpen = sidebar.classList.contains('drawer-open');

    // 반대편 드로어가 열려있으면 같이 닫아서 한 번에 하나만 열리게 함
    closeAllDrawers();

    if (!alreadyOpen) {
        // 모바일에서는 navbar가 2줄(가변 높이)이라 60px로 고정하지 않고
        // 실제 navbar 높이를 재서 사이드바/배경이 그 아래부터 시작되게 함
        const navbar = document.querySelector('.app-navbar');
        const navbarHeight = navbar ? navbar.offsetHeight + 'px' : '60px';

        sidebar.style.top = navbarHeight;
        sidebar.classList.add('drawer-open');

        if (backdrop) {
            backdrop.style.top = navbarHeight;
            backdrop.classList.add('active');
        }
    }
}

function closeAllDrawers() {
    document.getElementById('sidebar-left')?.classList.remove('drawer-open');
    document.getElementById('sidebar-right')?.classList.remove('drawer-open');
    document.getElementById('mobile-drawer-backdrop')?.classList.remove('active');
}

// 드로어가 열린 채로 화면을 다시 키워서 데스크탑 레이아웃으로 돌아가면
// 열림 상태가 그대로 남아있지 않도록 초기화
window.addEventListener('resize', () => {
    if (window.innerWidth > MOBILE_BREAKPOINT) {
        closeAllDrawers();
    }
});
