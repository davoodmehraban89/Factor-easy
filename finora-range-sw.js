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
const FINORA_CHUNK_SIZE = 16384;
const FINORA_CHUNK_VERSION = FINORA_RANGE_BUILD + "-" + FINORA_RANGE_WORKER_VERSION;
const FINORA_CHUNK_PREFIX = "/finora-chunks/" + FINORA_CHUNK_VERSION + "/";
let finoraChunkManifestPromise = null;

// Bound reads even if an intermediary returns an unexpected complete file.
// The resulting buffers are compared to an exact build manifest SHA-256.
async function finoraReadBounded(stream, limit) {
  if (!stream) throw new Error("Missing static response body");
  const reader = stream.getReader();
  const parts = [];
  let size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error("Static response exceeds expected size");
      }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
  return bytes;
}

async function finoraFetchSmall(path, limit, exactLength = false, validate = null) {
  await finoraAcquireRangeSlot();
  try {
    let lastError;
    // The owner network has intermittent short reads and resets. Allow
    // bounded progressively longer attempts without raising concurrency.
    const deadlines = [6000, 10000, 12000];
    for (const deadline of deadlines) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), deadline);
      try {
        const response = await fetch(new URL(path, self.location.origin), {
          method: "GET", credentials: "omit", redirect: "error", cache: "no-store",
          signal: controller.signal
        });
        if (response.status !== 200) throw new Error("Static chunk HTTP " + response.status);
        const bytes = await finoraReadBounded(response.body, limit);
        // A clean HTTP 200 with a short body must retry this piece, not
        // abandon the entire asset and fall back to the fragile Range path.
        if (exactLength && bytes.byteLength !== limit)
          throw new Error("Incomplete static chunk");
        // A manifest is a tiny document without a pre-known byte length. Its
        // structural validator must pass before a short HTTP 200 is accepted.
        if (validate) validate(bytes);
        return bytes;
      } catch (error) { lastError = error; }
      finally { clearTimeout(timer); }
    }
    throw lastError || new Error("Static chunk failed");
  } finally { finoraReleaseRangeSlot(); }
}

function finoraChunkManifest() {
  if (!finoraChunkManifestPromise) {
    finoraChunkManifestPromise = (async () => {
      const validateManifest = bytes => {
        const candidate = JSON.parse(new TextDecoder().decode(bytes));
        if (candidate.version !== FINORA_CHUNK_VERSION ||
            candidate.chunkSize !== FINORA_CHUNK_SIZE ||
            !candidate.assets || typeof candidate.assets !== "object")
          throw new Error("Invalid static chunk manifest");
        for (const key of ["/", "/js/core.js", "/js/bootstrap.js",
          "/js/finora-extension-bundle.js", "/js/generated-event-handlers.js",
          "/js/finora-pages-accounting.js"]) {
          if (!candidate.assets[key]) throw new Error("Incomplete static chunk manifest");
        }
      };
      const bytes = await finoraFetchSmall(
        FINORA_CHUNK_PREFIX + "manifest.json", 8192, false, validateManifest
      );
      return JSON.parse(new TextDecoder().decode(bytes));
    })().catch(error => {
      finoraChunkManifestPromise = null;
      throw error;
    });
  }
  return finoraChunkManifestPromise;
}

async function finoraRecoverChunks(url) {
  // Do not handle password recovery callbacks or arbitrary query strings.
  // A stale HTML/JS version must not silently get another version's chunks.
  const key = url.pathname === "/index.html" ? "/" : url.pathname;
  if (key !== "/" && !/^\/js\/[a-z0-9-]+\.js$/i.test(key)) return null;
  if (key === "/" && url.search) return null;
  if ([...url.searchParams.keys()].some(k => k !== "v") ||
      url.searchParams.getAll("v").length > 1) return null;
  if (typeof DecompressionStream !== "function" || !self.crypto?.subtle) return null;
  const manifest = await finoraChunkManifest();
  const entry = manifest.assets[key];
  if (!entry || entry.v !== url.searchParams.get("v")) return null;
  if (!/^[0-9a-f]{64}$/.test(entry.sha256) ||
      !Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > FINORA_RANGE_MAX_BYTES ||
      !Number.isSafeInteger(entry.packedSize) || entry.packedSize <= 0 ||
      entry.packedSize > FINORA_RANGE_MAX_BYTES)
    throw new Error("Invalid static asset metadata");
  const count = Math.ceil(entry.packedSize / FINORA_CHUNK_SIZE);
  const packed = new Uint8Array(entry.packedSize);
  for (let index = 0; index < count; index += FINORA_RANGE_PARALLEL) {
    const indices = Array.from({length: Math.min(FINORA_RANGE_PARALLEL, count-index)}, (_, i) => index+i);
    const results = await Promise.all(indices.map(async i => {
      const length = Math.min(FINORA_CHUNK_SIZE, entry.packedSize - i * FINORA_CHUNK_SIZE);
      const bytes = await finoraFetchSmall(FINORA_CHUNK_PREFIX + entry.sha256 + "/" + i + ".bin", length, true);
      return bytes;
    }));
    results.forEach((bytes, i) => packed.set(bytes, indices[i] * FINORA_CHUNK_SIZE));
  }
  const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"));
  const bytes = await finoraReadBounded(stream, entry.size);
  const hash = [...new Uint8Array(await self.crypto.subtle.digest("SHA-256", bytes))]
    .map(b => b.toString(16).padStart(2, "0")).join("");
  if (bytes.byteLength !== entry.size || hash !== entry.sha256)
    throw new Error("Static asset integrity mismatch");
  return new Response(bytes, {status: 200, headers: {
    "Content-Type": key === "/" ? "text/html; charset=utf-8" : "application/javascript; charset=utf-8",
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "X-Finora-Chunk-Recovered": FINORA_CHUNK_VERSION
  }});
}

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

self.addEventListener("message", event => {
  const message = event.data;
  if (!message || message.type !== "FINORA_CLAIM_CLIENTS" ||
      message.workerVersion !== FINORA_RANGE_WORKER_VERSION) return;
  const reply = event.ports && event.ports[0];
  event.waitUntil((async () => {
    await self.clients.claim();
    if (reply) reply.postMessage({
      type: "FINORA_CLAIM_CLIENTS",
      claimed: true,
      workerVersion: FINORA_RANGE_WORKER_VERSION
    });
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
          // Fetch decodes a complete HTTP-encoded response. Content-Length then
          // describes wire bytes, not the decoded ArrayBuffer.
          if (!response.headers.get("content-encoding") && declaredLength > 0 && bytes.byteLength !== declaredLength)
            throw new Error("Incomplete non-range response: expected " + declaredLength + ", got " + bytes.byteLength);
          const decodedHeaders = new Headers(response.headers);
          ["content-encoding", "content-length", "transfer-encoding"].forEach(name => decodedHeaders.delete(name));
          return { full: new Response(bytes, { status: 200, headers: decodedHeaders }) };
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

  // Primary low-bandwidth transport: ordinary independent GETs, not Range.
  // Keep the previously tested range route as a fallback for older assets
  // and deployments. An invalid chunk is never executed or cached.
  try {
    const chunked = await finoraRecoverChunks(url);
    if (chunked) {
      if (cache) { try { await cache.put(request, chunked.clone()); } catch (_) {} }
      return chunked;
    }
  } catch (error) {
    console.warn("Finora chunk delivery failed; trying ranges", url.pathname, String(error));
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
