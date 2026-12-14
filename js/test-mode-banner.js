// ============================================================================
// فاز ۵ — حالت آزمون، لایهٔ پوسته.
//
// این فایل عمداً کوچک و مستقل است: بنر باید حتی وقتی نمای اسناد باز نیست هم
// دیده شود. اگر بنر فقط داخل یک نما نوشته شود، کاربری که در نمای دیگر است
// نمی‌فهمد دادهٔ آزمایشی می‌بیند — و همان لحظه است که عدد اشتباه به گزارش
// رسمی می‌رود.
// ============================================================================
(function () {
  'use strict';

  function settings() {
    try { return (typeof getMySettings === 'function' ? getMySettings() : null) || {}; }
    catch (e) { return {}; }
  }

  function enabled() {
    const s = settings();
    if (typeof isTestModeEnabled === 'function') return isTestModeEnabled(s);
    return s.FINORA_TEST_MODE === true;
  }

  function paint() {
    const slot = document.getElementById('finora-test-mode-slot');
    if (!slot) return;
    if (!enabled()) { slot.innerHTML = ''; return; }
    slot.innerHTML = typeof TEST_MODE_BANNER_HTML !== 'undefined'
      ? TEST_MODE_BANNER_HTML
      : '<div style="background:#b91c1c;color:#fff;padding:10px;text-align:center;' +
        'font-weight:700">حالت آزمون روشن است</div>';
  }

  // روشن/خاموش‌کردن صریح، با تأیید. خاموش‌کردن هم تأیید می‌خواهد چون کاربر
  // ممکن است فکر کند دادهٔ آزمون پاک می‌شود؛ نمی‌شود.
  function toggle() {
    const on = enabled();
    const q = on
      ? 'حالت آزمون خاموش شود؟ داده‌های آزمایشی حذف نمی‌شوند، فقط برچسب برداشته می‌شود.'
      : 'حالت آزمون روشن شود؟ داده‌هایی که در این حالت ثبت می‌شوند آزمایشی‌اند و برای گزارش رسمی معتبر نیستند.';
    if (!window.confirm(q)) return false;
    const s = settings();
    const next = typeof setTestMode === 'function'
      ? setTestMode(s, !on, { by: (window.currentUser && currentUser.id) || '' })
      : s;
    if (typeof saveMySettings === 'function') saveMySettings(next);
    else if (typeof saveDatastore === 'function') { Object.assign(s, next); saveDatastore(); }
    paint();
    return !on;
  }

  window.finoraPaintTestMode = paint;
  window.finoraToggleTestMode = toggle;
  window.finoraTestModeEnabled = enabled;

  if(typeof window.finoraWhenAppAssetsReady==='function')window.finoraWhenAppAssetsReady(paint);
else if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',paint,{once:true});
else document.addEventListener('DOMContentLoaded',paint,{once:true});
})();
