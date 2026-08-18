// ==========================================================================
// Cloudflare Worker 진입점 (Git 연동 빌드용, wrangler.toml의 main이 이 파일을 가리킴)
//
// - "/imgbb-upload" 로 오는 POST 요청만 이 코드가 직접 처리
// - 그 외 모든 요청(html, css, js, 이미지 등)은 그대로 정적 파일로 서빙
//   (env.ASSETS.fetch(request) 가 지금까지 하던 정적 호스팅을 그대로 대체함)
//
// [배포 위치] 레포 루트/src/worker.js  (wrangler.toml의 main = "src/worker.js"와 경로 일치해야 함)
// ==========================================================================

const SUPABASE_URL = "https://pmoxmrzjflqqwsiacwrs.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBtb3htcnpqZmxxcXdzaWFjd3JzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQwMjcyOTcsImV4cCI6MjA5OTYwMzI5N30.cEiAeN22YDc-dV77DAZulr-1pigOuOG3Ttmjq_zgqdI";

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        // 이 경로만 동적 로직으로 처리
        if (url.pathname === "/imgbb-upload") {
            if (request.method === "OPTIONS") {
                return new Response(null, { status: 204 });
            }
            if (request.method !== "POST") {
                return json({ error: "POST 요청만 허용됩니다." }, 405);
            }
            return handleImgbbUpload(request, env);
        }

        // 나머지는 지금까지처럼 정적 파일 그대로 서빙 (html, css, js, 이미지 등)
        return env.ASSETS.fetch(request);
    },
};

async function handleImgbbUpload(request, env) {
    if (!env.IMGBB_API_KEY) {
        console.error("IMGBB_API_KEY 시크릿이 설정되어 있지 않습니다. (대시보드 > Settings > Variables and Secrets)");
        return json({ error: "서버 설정 오류" }, 500);
    }

    // 1. 로그인 여부 검증 (Supabase auth REST 엔드포인트로 access_token 확인)
    const authHeader = request.headers.get("Authorization");
    if (!authHeader) {
        return json({ error: "로그인이 필요합니다." }, 401);
    }

    const userCheck = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: authHeader,
        },
    });

    if (!userCheck.ok) {
        return json({ error: "로그인이 필요합니다." }, 401);
    }

    // 2. 이미지 파일 꺼내기 (multipart/form-data, key: "image")
    let formData;
    try {
        formData = await request.formData();
    } catch {
        return json({ error: "잘못된 요청 형식입니다." }, 400);
    }

    const file = formData.get("image");
    if (!file || typeof file === "string") {
        return json({ error: "이미지 파일이 없습니다." }, 400);
    }

    const MAX_SIZE = 8 * 1024 * 1024; // 8MB
    if (file.size > MAX_SIZE) {
        return json({ error: "이미지 용량은 8MB를 넘을 수 없습니다." }, 400);
    }

    // 3. imgbb로 업로드 (키는 여기, Worker 안에서만 사용됨)
    const imgbbForm = new FormData();
    imgbbForm.append("image", file);

    try {
        const imgbbRes = await fetch(
            `https://api.imgbb.com/1/upload?key=${env.IMGBB_API_KEY}`,
            { method: "POST", body: imgbbForm }
        );
        const result = await imgbbRes.json();

        if (!result?.success) {
            console.error("imgbb 업로드 실패:", result);
            return json({ error: result?.error?.message || "이미지 업로드에 실패했습니다." }, 502);
        }

        return json({ url: result.data.url }, 200);
    } catch (err) {
        console.error("imgbb 호출 중 오류:", err);
        return json({ error: "이미지 업로드 중 오류가 발생했습니다." }, 500);
    }
}

function json(body, status) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}
