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
    document.documentElement.appendChild(notice);
  }

  (async function installAndTakeControl() {
    try {
      await navigator.serviceWorker.register(workerUrl, { scope: "/", updateViaCache: "none" });
      await navigator.serviceWorker.ready;
      if (!isCurrentWorker()) {
        await new Promise(resolve => {
          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            navigator.serviceWorker.removeEventListener("controllerchange", onChange);
            resolve();
          };
          const onChange = () => { if (isCurrentWorker()) finish(); };
          const timer = setTimeout(finish, 15000);
          navigator.serviceWorker.addEventListener("controllerchange", onChange);
          if (isCurrentWorker()) finish();
        });
      }
      if (isCurrentWorker()) {
        location.reload();
      } else {
        showRecoveryNotice();
        console.error("Finora range recovery worker did not take control");
      }
    } catch (error) {
      showRecoveryNotice();
      console.error("Finora range recovery registration failed", error);
    }
  })();
})();
