// ============================================================================
// فاز ۵ — حالت آزمون، لایهٔ پوسته.
//
// این فایل فقط **نمایش** است. پرچم در سرور است، در جدول
// finora_company_test_mode، به‌ازای هر شرکت، و فقط مالک سازمان آن را عوض
// می‌کند. نسخهٔ قبلی پرچم را در localStorage نگه می‌داشت؛ هر کسی با کنسول
// مرورگر می‌توانست روشنش کند و هیچ نوشتنی در سرور سنجیده نمی‌شد.
//
// مهم: اگر وضعیت سرور در دسترس نباشد، بنر **نمایش داده نمی‌شود** ولی یک
// هشدار قرمز نشان داده می‌شود که «وضعیت نامعلوم است». ندانستن حالت آزمون با
// خاموش‌بودن آن یکی نیست، و پنهان‌کردن این تفاوت خودش یک خطر است.
// ============================================================================
(function () {
  'use strict';

  const SLOT = 'finora-test-mode-slot';

  function settings() {
    try { return (typeof getMySettings === 'function' ? getMySettings() : null) || {}; }
    catch (e) { return {}; }
  }

  function companyId() {
    try {
      if (typeof dashboardCompanyId === 'function') {
        const c = dashboardCompanyId();
        if (c) return c;
      }
    } catch (e) { /* ادامه */ }
    const s = settings();
    return s.default_company_id || '';
  }

  // وضعیت را از سرور می‌خواند. نتیجه: {known:boolean, enabled:boolean}
  async function readServerState() {
    const co = companyId();
    if (!co) return {known: false, enabled: false};
    const fn = window.afRpc || window.finoraRpc || null;
    if (typeof fn !== 'function') return {known: false, enabled: false};
    try {
      const rows = await fn('finora_test_mode_enabled', {
        p_organization: (typeof afOrganizationId === 'function' ? afOrganizationId() : null),
        p_company: co,
      });
      const value = Array.isArray(rows) ? rows[0] : rows;
      const enabled = value === true || value === 'true'
        || (value && (value.e === true || value.finora_test_mode_enabled === true));
      return {known: true, enabled: Boolean(enabled)};
    } catch (e) {
      return {known: false, enabled: false};
    }
  }

  function banner(enabled) {
    if (enabled) {
      return '<div id="finora-test-mode-banner" dir="rtl" role="alert" ' +
        'style="position:sticky;top:0;z-index:9999;background:#b91c1c;color:#fff;' +
        'padding:10px 14px;font-weight:700;text-align:center;font-family:Tahoma,sans-serif">' +
        '⚠️ حالت آزمون این شرکت روشن است — داده‌های این نشست آزمایشی‌اند و برای گزارش رسمی معتبر نیستند.' +
        '</div>';
    }
    return '';
  }

  function unknownBanner() {
    return '<div id="finora-test-mode-unknown" dir="rtl" ' +
      'style="background:#92400e;color:#fff;padding:8px 14px;font-size:13px;' +
      'text-align:center;font-family:Tahoma,sans-serif">' +
      'وضعیت حالت آزمون نامعلوم است (سرور پاسخ نداد). برای اطمینان، وضعیت را از تنظیمات همان شرکت بررسی کنید.' +
      '</div>';
  }

  async function paint() {
    const slot = document.getElementById(SLOT);
    if (!slot) return;
    const state = await readServerState();
    if (!state.known) { slot.innerHTML = unknownBanner(); return; }
    slot.innerHTML = banner(state.enabled);
  }

  // روشن/خاموش فقط از راه سرور. اگر سرور رد کند، پیام همان خطای سرور است.
  async function toggle(reason) {
    const co = companyId();
    if (!co) { window.alert('شرکت فعال مشخص نیست.'); return false; }
    // سازمان باید صریح فرستاده شود. سرور آن را حدس نمی‌زند: برای کاربری که
    // مالک دو سازمان است، حدس سرور می‌تواند پرچم را در سازمان اشتباه بگذارد
    // و بی‌صدا دروازهٔ شرکت دیگر را روشن کند.
    const org = (typeof afOrganizationId === 'function' ? afOrganizationId() : null);
    if (!org) { window.alert('سازمان فعال مشخص نیست؛ حالت آزمون روشن نشد.'); return false; }
    const state = await readServerState();
    if (!state.known) {
      window.alert('وضعیت فعلی از سرور خوانده نشد؛ برای تغییر، ابتدا اتصال را بررسی کنید.');
      return false;
    }
    const q = state.enabled
      ? 'حالت آزمون این شرکت خاموش شود؟ داده‌هایی که در حالت آزمون ساخته شده‌اند حذف نمی‌شوند.'
      : 'حالت آزمون این شرکت روشن شود؟ بازگشت سند قطعی به موقت و حذف مستقیم فقط در این حالت ممکن می‌شود و دادهٔ آزمایشی با دادهٔ واقعی قاطی می‌شود.';
    if (!window.confirm(q)) return false;
    const fn = window.afRpc || window.finoraRpc;
    if (typeof fn !== 'function') { window.alert('اتصال سرور در دسترس نیست.'); return false; }
    try {
      await fn('finora_test_mode_set', {
        p_organization: org, p_company: co,
        p_enabled: !state.enabled, p_note: reason || '',
      });
    } catch (e) {
      window.alert('تغییر حالت آزمون انجام نشد: ' + String((e && e.message) || e));
      return false;
    }
    await paint();
    return !state.enabled;
  }

  window.finoraPaintTestMode = paint;
  window.finoraToggleTestMode = toggle;
  window.finoraTestModeState = readServerState;

  if(typeof window.finoraWhenAppAssetsReady==='function')window.finoraWhenAppAssetsReady(paint);
else if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',paint,{once:true});
else document.addEventListener('DOMContentLoaded',paint,{once:true});
})();
