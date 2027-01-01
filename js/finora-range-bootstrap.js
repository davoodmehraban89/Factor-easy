/* Register the range-recovery worker before the parser reaches large page assets. */
(function () {
  if (window.__FINORA_RANGE_BOOTSTRAP_STARTED) return;
  window.__FINORA_RANGE_BOOTSTRAP_STARTED = true;

  const forced = window.__FINORA_RANGE_FORCE__ === true;
  const productionHost = /^(?:www\.)?factoreasy\.ir$/i.test(location.hostname);
  if (!forced && !productionHost) return;
  if (!("serviceWorker" in navigator)) return;

  const meta = document.querySelector('meta[name="finora-build"]');
  const build = meta && meta.content;
  if (!build || build === "dev") return;
  const bootstrapUrl = document.currentScript && document.currentScript.src;
  const workerVersion = bootstrapUrl ? new URL(bootstrapUrl).searchParams.get("sw") : "";
  if (!workerVersion) return;
  const workerUrl = new URL("/finora-range-sw.js?v=" + encodeURIComponent(build) + "&sw=" + encodeURIComponent(workerVersion), location.origin).href;
  const isCurrentWorker = () => navigator.serviceWorker.controller &&
    navigator.serviceWorker.controller.scriptURL === workerUrl;

  if (isCurrentWorker()) return;

  function showRecoveryNotice() {
    if (!document.documentElement || document.getElementById("finora-range-recovery-notice")) return;
    const notice = document.createElement("div");
    notice.id = "finora-range-recovery-notice";
    notice.setAttribute("role", "alert");
    notice.textContent = "دریافت فایل‌های برنامه کامل نشد. تا بازگشت اتصال، عملیات جدید انجام ندهید؛ وضعیت ثبت‌های قبلی را در فهرست اسناد بررسی کنید.";
    notice.style.cssText = "position:fixed;z-index:2147483647;inset:12px 12px auto;padding:14px 18px;background:#fff4e5;color:#713f12;border:1px solid #f59e0b;border-radius:12px;font:14px/2 Tahoma,sans-serif;box-shadow:0 8px 30px #0002";
    const recoveryLink = document.createElement("a");
    // Carry callback values in the fragment: they are not sent to Pages/edge request logs.
    const recoveryUrl = new URL("/recovery.html", location.origin);
    const callback = new URLSearchParams();
    if (location.search) callback.set("finora_return_search", location.search);
    if (location.hash) callback.set("finora_return_hash", location.hash);
    const callbackFragment = callback.toString();
    if (callbackFragment) recoveryUrl.hash = callbackFragment;
    recoveryLink.href = recoveryUrl.href;
    recoveryLink.textContent = "بازکردن مسیر بازیابی";
    recoveryLink.style.cssText = "display:inline-block;margin-inline-start:8px;color:#1d4ed8;text-decoration:underline;font-weight:700";
    notice.appendChild(document.createTextNode(" "));
    notice.appendChild(recoveryLink);
    document.documentElement.appendChild(notice);
  }

  function openRecoveryPage(code) {
    // Never discard OAuth/password-recovery callback parameters or a caller's
    // fragment. In those cases, leave a visible manual recovery link instead.
    if (location.pathname === "/recovery.html" || location.search || location.hash) {
      showRecoveryNotice();
      console.error("Finora range recovery bootstrap failed", code);
      return;
    }
    try {
      location.replace(new URL("/recovery.html", location.origin).href);
    } catch (_) {
      showRecoveryNotice();
      console.error("Finora range recovery bootstrap failed", code);
    }
  }

  function withDeadline(promise, deadline, code) {
    return new Promise((resolve, reject) => {
      const remaining = Math.max(0, deadline - Date.now());
      const timer = setTimeout(() => reject(new Error(code)), remaining);
      Promise.resolve(promise).then(
        value => { clearTimeout(timer); resolve(value); },
        error => { clearTimeout(timer); reject(error); }
      );
    });
  }

  async function askWorkerToClaim(activeWorker, deadline) {
    if (!activeWorker || activeWorker.scriptURL !== workerUrl)
      throw new Error("SW_ACTIVE_VERSION_MISMATCH");
    if (typeof MessageChannel !== "function")
      throw new Error("SW_MESSAGE_CHANNEL_UNAVAILABLE");
    const channel = new MessageChannel();
    try {
      const acknowledgement = new Promise((resolve, reject) => {
        channel.port1.onmessage = event => {
          const data = event.data || {};
          if (data.type === "FINORA_CLAIM_CLIENTS" &&
              data.claimed === true && data.workerVersion === workerVersion) resolve();
          else reject(new Error("SW_CLAIM_ACK_INVALID"));
        };
        channel.port1.onmessageerror = () => reject(new Error("SW_CLAIM_ACK_INVALID"));
      });
      activeWorker.postMessage(
        { type: "FINORA_CLAIM_CLIENTS", workerVersion },
        [channel.port2]
      );
      await withDeadline(acknowledgement, deadline, "SW_CLAIM_TIMEOUT");
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  }

  (async function installAndTakeControl() {
    // Bound the complete registration -> activation -> controller sequence.
    // navigator.serviceWorker.ready can otherwise remain pending forever.
    const deadline = Date.now() + 20000;
    try {
      const registration = await withDeadline(
        navigator.serviceWorker.register(workerUrl, { scope: "/", updateViaCache: "none" }),
        deadline,
        "SW_REGISTER_TIMEOUT"
      );
      const readyRegistration = await withDeadline(
        navigator.serviceWorker.ready,
        deadline,
        "SW_READY_TIMEOUT"
      );
      if (!isCurrentWorker()) {
        const activeWorker = readyRegistration.active || registration.active;
        // Activation can complete without the first client being claimed on
        // some interrupted navigations. Ask the exact build worker to claim
        // this client explicitly, then verify the controller before reload.
        await askWorkerToClaim(activeWorker, deadline);
      }
      if (!isCurrentWorker()) {
        await new Promise((resolve, reject) => {
          let finished = false;
          const finish = error => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            navigator.serviceWorker.removeEventListener("controllerchange", onChange);
            if (error) reject(error);
            else resolve();
          };
          const onChange = () => { if (isCurrentWorker()) finish(); };
          const timer = setTimeout(
            () => finish(new Error("SW_CONTROL_TIMEOUT")),
            Math.max(0, deadline - Date.now())
          );
          navigator.serviceWorker.addEventListener("controllerchange", onChange);
          if (isCurrentWorker()) finish();
        });
      }
      if (isCurrentWorker()) {
        location.reload();
      } else {
        openRecoveryPage("SW_CONTROL_TIMEOUT");
      }
    } catch (error) {
      openRecoveryPage(error && error.message ? error.message : "SW_REGISTRATION_FAILED");
    }
  })();
})();
