// ==========================================================================
// 상점 (SHOP) 화면 로직
//
// 이 화면이 동작하려면 supabase 프로젝트에 shop-schema.sql이 먼저 적용되어
// profiles.gems 컬럼 / shop_items / user_items 테이블 / purchase_shop_item RPC가
// 만들어져 있어야 합니다. (아래 채팅에서 별첨한 shop-schema.sql 참고)
// ==========================================================================

let shopItemsCache = [];

document.addEventListener("DOMContentLoaded", () => {
    // 상점 탭 활성화 (회색 표시)
    const activeTab = document.getElementById("tab-shop");
    if (activeTab) activeTab.classList.add("active-tab");

    loadShop();
});

// 로그인 / 로그아웃 시 잔액·구매버튼 상태를 다시 그리기 위해 구독
window.addEventListener("undergarden:auth-changed", () => {
    loadShop();
});

// 잔액 + 상품 목록 + 내 보유 수량을 불러와서 화면을 그림
async function loadShop() {
    const container = document.getElementById("shop-container");
    if (!container) return;

    container.innerHTML = `<p class="shop-loading-text">불러오는 중...</p>`;

    const loggedIn = isLoggedIn();

    const [gems, items, myItems, checkinStatus] = await Promise.all([
        loggedIn ? fetchMyGems() : Promise.resolve(0),
        fetchShopItems(),
        loggedIn ? fetchMyItems() : Promise.resolve([]),
        loggedIn ? fetchMyCheckinStatus() : Promise.resolve({ streak: 0, checkedToday: false })
    ]);

    const ownedMap = {};
    myItems.forEach(row => { ownedMap[row.item_key] = row.quantity; });

    shopItemsCache = items;
    renderShop(loggedIn, gems, items, ownedMap, checkinStatus);
}

function renderShop(loggedIn, gems, items, ownedMap, checkinStatus) {
    const container = document.getElementById("shop-container");
    if (!container) return;

    const itemCards = items.length
        ? items.map(item => renderShopItemCard(item, loggedIn, ownedMap[item.item_key] || 0)).join("")
        : `<p class="shop-empty-text">현재 판매 중인 상품이 없습니다.</p>`;

    container.innerHTML = `
        <div class="view-header">
            <h2>상점</h2>
            <div class="gem-pill" onclick="loadShop()" title="새로고침">
                <img src="../icon/gem-icon.png" alt="젬" class="gem-icon" width="18" height="18">
                <span>${loggedIn ? formatGemCount(gems) : "-"}</span>
            </div>
        </div>

        <div class="checkin-banner">
            <div class="checkin-info">
                <div class="checkin-title">일일 출석체크</div>
                <div class="checkin-desc">매일 출석하고 젬을 받아가세요! (7일 연속 출석 시 보너스 30젬)</div>
                ${loggedIn && checkinStatus.streak > 0 ? `<div class="checkin-streak">🔥 연속 ${checkinStatus.streak}일째</div>` : ""}
            </div>
            <button class="action-btn checkin-btn" ${!loggedIn || checkinStatus.checkedToday ? "disabled" : ""} onclick="handleCheckinClick()">
                ${!loggedIn ? "로그인 필요" : checkinStatus.checkedToday ? "오늘 출석 완료" : "출석체크 하기"}
            </button>
        </div>

        <h3 class="shop-section-title">🎫 Ticket</h3>
        <div class="shop-item-grid" id="shop-item-grid">
            ${itemCards}
        </div>

        ${!loggedIn ? `<p class="shop-login-hint">로그인 후 아이템을 구매할 수 있습니다.</p>` : ""}
    `;

    // 그리드가 새로 렌더링될 때마다 가로 휠 스크롤 리스너를 다시 붙임
    setupShopGridWheelScroll();
}

// [추가] 세로 마우스 휠 스크롤을 가로 스크롤로 변환 (한 줄 가로 스크롤 UX)
function setupShopGridWheelScroll() {
    const grid = document.getElementById("shop-item-grid");
    if (!grid) return;

    grid.addEventListener("wheel", (e) => {
        // 가로로 스크롤할 내용이 있을 때만 가로 스크롤로 가로채고, 없으면 기본 동작(세로 스크롤) 유지
        if (grid.scrollWidth <= grid.clientWidth) return;

        e.preventDefault();
        grid.scrollLeft += e.deltaY;
    }, { passive: false });
}

function renderShopItemCard(item, loggedIn, ownedQty) {
    const disabledAttr = loggedIn ? "" : "disabled";
    const buyLabel = loggedIn ? `${formatGemCount(item.price)} 젬으로 구매` : "로그인 필요";

    const iconSrc = "../icon/" + (item.icon || "gem-icon.png");

    return `
        <div class="shop-item-card">
            <img class="shop-item-icon-img" src="${iconSrc}" alt="${item.name}" onerror="this.src='../icon/gem-icon.png'">
            <div class="shop-item-name">${item.name}</div>
            <div class="shop-item-desc">${item.description || ""}</div>
            <div class="shop-item-price"><img src="../icon/gem-icon.png" alt="젬" class="gem-icon" width="18" height="18">${formatGemCount(item.price)}</div>
            <div class="shop-item-owned" style="${ownedQty > 0 ? '' : 'visibility:hidden;'}">보유: ${ownedQty}개</div>
            <button class="action-btn shop-buy-btn" ${disabledAttr} onclick="handleBuyClick('${item.item_key}')">
                ${buyLabel}
            </button>
        </div>
    `;
}

function formatGemCount(n) {
    return Number(n || 0).toLocaleString("ko-KR");
}

async function handleCheckinClick() {
    if (!isLoggedIn()) {
        alert("로그인 후 이용해주세요.");
        window.location.href = '/login.html';
        return;
    }

    const result = await performDailyCheckin();

    if (!result.ok) {
        alert(result.error || "출석체크 중 문제가 발생했습니다.");
        loadShop();
        return;
    }

    alert(`출석체크 완료! +${result.reward}젬을 받았습니다. (연속 ${result.streak}일째)`);
    loadShop();
}

async function handleBuyClick(itemKey) {
    if (!isLoggedIn()) {
        alert("로그인 후 이용해주세요.");
        window.location.href = '/login.html';
        return;
    }

    const item = shopItemsCache.find(i => i.item_key === itemKey);
    const itemName = item ? item.name : "아이템";
    const price = item ? item.price : 0;

    if (!confirm(`${itemName}을(를) ${formatGemCount(price)}젬으로 구매하시겠습니까?`)) return;

    const result = await purchaseShopItem(itemKey);

    if (!result.ok) {
        alert(result.error || "구매 중 문제가 발생했습니다.");
        return;
    }

    alert(`${itemName} 구매가 완료되었습니다!`);
    loadShop();

    // [수정] 확성기 티켓을 구매했을 수도 있으므로, 좌측 확성기 패널의
    // 보유 수량/버튼 활성화 상태도 즉시 갱신해줌.
    // (원래는 로그인/로그아웃 시에만 refreshMegaphonePanel이 호출되어서,
    //  상점에서 방금 산 티켓이 새로고침 전까지는 "사용하기" 버튼에 반영 안 되는 버그가 있었음)
    if (typeof refreshMegaphonePanel === "function") {
        refreshMegaphonePanel();
    }
}
