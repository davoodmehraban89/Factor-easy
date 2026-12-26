/* Finora static-asset range recovery. Public assets only; no API/auth data is cached. */
const FINORA_RANGE_BUILD = "__FINORA_RANGE_BUILD__";
const FINORA_RANGE_WORKER_VERSION = "__FINORA_RANGE_WORKER_VERSION__";
const FINORA_RANGE_PATHS = new Set(__FINORA_RANGE_PATHS__);
const FINORA_RANGE_CACHE = "finora-range-" + FINORA_RANGE_BUILD + "-" + FINORA_RANGE_WORKER_VERSION;
const FINORA_RANGE_CHUNK = 32768;
const FINORA_RANGE_PARALLEL = 2;
const FINORA_RANGE_MAX_IN_FLIGHT = 2;
const FINORA_RANGE_RETRIES = 1;
const FINORA_RANGE_TIMEOUT_MS = 15000;
let finoraRangeActive = 0;
const finoraRangeWaiters = [];

async function finoraAcquireRangeSlot() {
  if (finoraRangeActive < FINORA_RANGE_MAX_IN_FLIGHT) {
    finoraRangeActive++;
    return;
  }
  await new Promise(resolve => finoraRangeWaiters.push(resolve));
}

function finoraReleaseRangeSlot() {
  const next = finoraRangeWaiters.shift();
  if (next) next();
  else finoraRangeActive = Math.max(0, finoraRangeActive - 1);
}
const FINORA_RANGE_MAX_BYTES = 12 * 1024 * 1024;

self.addEventListener("install", event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    await self.clients.claim();
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith("finora-range-") && key !== FINORA_RANGE_CACHE)
      .map(key => caches.delete(key)));
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" || request.headers.has("range")) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!FINORA_RANGE_PATHS.has(url.pathname)) return;

  event.respondWith(finoraRecoverAsset(request).catch(error => {
    console.error("Finora static asset recovery failed", url.pathname, String(error));
    if (request.mode === "navigate") return finoraRecoveryPage();
    return new Response("FINORA_RANGE_RECOVERY_FAILED", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
    });
  }));
});

async function finoraFetchRange(url, start, end, etag, total) {
  await finoraAcquireRangeSlot();
  try {
    let lastError;
    for (let attempt = 0; attempt <= FINORA_RANGE_RETRIES; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FINORA_RANGE_TIMEOUT_MS);
      try {
        const headers = new Headers({ Range: "bytes=" + start + "-" + end });
        // GitHub Pages can ignore Range when If-Range is present; compare ETag on each 206 instead.
        const response = await fetch(url, {
          method: "GET",
          headers,
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal
        });
        if (response.status === 200 && start === 0) {
          const declaredLength = Number(response.headers.get("content-length"));
          if (declaredLength > FINORA_RANGE_MAX_BYTES)
            throw new Error("Non-range asset exceeds recovery limit: " + declaredLength);
          const bytes = await response.arrayBuffer();
          if (bytes.byteLength > FINORA_RANGE_MAX_BYTES)
            throw new Error("Non-range asset exceeds recovery limit: " + bytes.byteLength);
          if (declaredLength > 0 && bytes.byteLength !== declaredLength)
            throw new Error("Incomplete non-range response: expected " + declaredLength + ", got " + bytes.byteLength);
          return { full: new Response(bytes, { status: 200, headers: response.headers }) };
        }
        if (response.status !== 206) throw new Error("Unexpected range HTTP " + response.status);
        const contentRange = response.headers.get("content-range") || "";
        const match = contentRange.match(/^bytes (\d+)-(\d+)\/(\d+)$/i);
        if (!match) throw new Error("Missing/invalid Content-Range");
        const actualStart = Number(match[1]);
        const actualEnd = Number(match[2]);
        const actualTotal = Number(match[3]);
        if (actualStart !== start || actualEnd !== Math.min(end, actualTotal - 1))
          throw new Error("Range boundaries do not match request");
        if (total !== undefined && actualTotal !== total)
          throw new Error("Asset size changed during range transfer");
        const responseEtag = response.headers.get("etag") || "";
        if (etag && responseEtag !== etag)
          throw new Error("Asset ETag changed or disappeared during range transfer");
        if (response.headers.get("content-encoding"))
          throw new Error("Encoded range responses are not supported");
        const bytes = await response.arrayBuffer();
        const expectedLength = actualEnd - actualStart + 1;
        if (bytes.byteLength !== expectedLength)
          throw new Error("Incomplete range: expected " + expectedLength + ", got " + bytes.byteLength);
        return { bytes, headers: response.headers, total: actualTotal, etag: responseEtag };
      } catch (error) {
        lastError = error;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError || new Error("Range transfer failed");
  } finally {
    finoraReleaseRangeSlot();
  }
}

async function finoraRecoverAsset(request) {
  const url = new URL(request.url);
  // Only immutable/versioned assets are cached; root HTML and unversioned files always revalidate.
  const cache = url.searchParams.has("v") ? await caches.open(FINORA_RANGE_CACHE) : null;
  if (cache) {
    const cached = await cache.match(request);
    if (cached) return cached;
  }

  const first = await finoraFetchRange(request.url, 0, FINORA_RANGE_CHUNK - 1, "", undefined);
  if (first.full) return first.full;
  if (first.total <= 0 || first.total > FINORA_RANGE_MAX_BYTES)
    throw new Error("Asset size outside recovery limit: " + first.total);

  const count = Math.ceil(first.total / FINORA_RANGE_CHUNK);
  if (count > 1 && !first.etag) throw new Error("Missing ETag for multi-range asset consistency");
  const parts = new Array(count);
  parts[0] = first.bytes;
  const jobs = [];
  for (let index = 1; index < count; index++) {
    const start = index * FINORA_RANGE_CHUNK;
    const end = Math.min(first.total - 1, start + FINORA_RANGE_CHUNK - 1);
    jobs.push({ index, start, end });
  }

  for (let offset = 0; offset < jobs.length; offset += FINORA_RANGE_PARALLEL) {
    const batch = jobs.slice(offset, offset + FINORA_RANGE_PARALLEL);
    const results = await Promise.all(batch.map(job =>
      finoraFetchRange(request.url, job.start, job.end, first.etag, first.total)));
    results.forEach((result, index) => {
      if (result.full) throw new Error("Unexpected full response for a later range");
      parts[batch[index].index] = result.bytes;
    });
  }

  const headers = new Headers(first.headers);
  ["content-range", "content-length", "content-encoding", "transfer-encoding"].forEach(name => headers.delete(name));
  headers.set("X-Finora-Range-Recovered", FINORA_RANGE_BUILD);
  const response = new Response(new Blob(parts), { status: 200, headers });
  if (cache) {
    try { await cache.put(request, response.clone()); } catch (_) { /* Cache quota must not block a valid response. */ }
  }
  return response;
}

function finoraRecoveryPage() {
  const html = '<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>اتصال فینورا</title><body style="font-family:Tahoma,sans-serif;background:#f4f7fb;color:#14213d;padding:32px;line-height:2"><h2>دریافت فایل‌های فینورا کامل نشد</h2><p>صفحه به‌طور کامل بارگذاری نشد. اگر پیش از این عملیاتی ثبت کرده‌اید، وضعیت آن را در فهرست اسناد بررسی کنید و از ارسال دوباره خودداری کنید.</p><p><a href="/">برای تلاش دوباره اینجا را انتخاب کنید</a></p></body></html>';
  return new Response(html, {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
  });
}
