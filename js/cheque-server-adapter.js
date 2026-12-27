/* Finora — آداپتر چک: کلاینت دیگر وضعیت را نمی‌نویسد (ADR-018)
 *
 * چرا: نسخهٔ قبلی commitSaveCheque وضعیت را مستقیم از dropdown در datastore
 * می‌نوشت. یعنی چک می‌توانست «باطل» یا «وصول‌شده» به دنیا بیاید و وضعیت بدون
 * هیچ سند یا رویدادی عوض شود. سرور (فاز ۲ و R3) این را ممنوع می‌کند؛ کلاینت
 * باید همان مسیر مجاز را صدا بزند.
 *
 * قاعده‌های این فایل:
 *   ۱) هیچ نوشتن مستقیم وضعیت روی datastore — نه در ثبت، نه در ویرایش.
 *   ۲) تغییر وضعیت فقط با `chequeTransition` (تابع سرور).
 *   ۳) نبود موتور = خطای صریح، نه نوشتن محلی «موقت».
 */
(function (root) {
  'use strict';

  function engine() {
    if (typeof root.FinoraPostingEngine !== 'object' || !root.FinoraPostingEngine) {
      throw new Error('FINORA_ENGINE_UNAVAILABLE: posting engine is not loaded');
    }
    return root.FinoraPostingEngine;
  }

  // چک تازه همیشه در وضعیت registered متولد می‌شود؛ وضعیت از فرم خوانده نمی‌شود.
  function initialChequeRecord(form) {
    const f = form && typeof form === 'object' ? form : {};
    const amount = Number(f.amount) || 0;
    const direction = String(f.direction || '').toLowerCase();
    if (!String(f.sayad_id || '').trim() || amount <= 0
        || !['inbound', 'outbound'].includes(direction)) {
      throw new Error('FINORA_CHEQUE_INPUT_INVALID: شناسهٔ صیادی، جهت معتبر و مبلغ مثبت لازم است');
    }
    return {
      direction,
      contactId: f.contactId || '',
      contactName: f.contactName || '',
      sayad_id: String(f.sayad_id).trim(),
      bank: f.bank || '',
      amount: amount,
      due_date: f.due_date || '',
      status: 'registered', // ثابت — نه از فرم
    };
  }

  // نگاشت جهت محلی به واژگان سرور.
  // قرارداد سرور (finora_cheque_transition_allowed) برای انتقال‌های حساس
  // 'received' می‌خواهد، ولی رابط کاربری 'inbound' ذخیره می‌کند. بی این نگاشت،
  // دکمهٔ «خواباندن» در دنیای واقعی همیشه رد می‌شد — و گیت من آن را نمی‌گرفت
  // چون موتور شبیه‌سازی‌شده‌اش بررسی جهت نداشت.
  const SERVER_DIRECTION = { inbound: 'received', outbound: 'paid' };
  function toServerDirection(direction) {
    const d = String(direction || '').toLowerCase();
    return SERVER_DIRECTION[d] || (d === 'received' || d === 'paid' ? d : '');
  }

  // تغییر وضعیت: فقط از مسیر سرور. خروجی سرور منبع حقیقت است، نه حدس کلاینت.
  async function changeChequeStatus(chequeId, toStatus, opts) {
    const o = opts || {};
    const from = String(o.from || o.fromStatus || '');
    const to = String(toStatus || '');
    const direction = toServerDirection(o.direction);
    if (!String(chequeId || '').trim()) throw new Error('FINORA_CHEQUE_ID_REQUIRED');
    if (!from || !to) throw new Error('FINORA_CHEQUE_STATUS_REQUIRED: وضعیت فعلی و مقصد لازم است');
    if (!direction) throw new Error('FINORA_CHEQUE_DIRECTION_INVALID: جهت چک معتبر نیست');
    // قرارداد واقعی posting-engine-client از from/to استفاده می‌کند؛ toStatus
    // فقط نام پارامتر رابط کاربری است و نباید به مرز RPC نشت کند.
    const result = await engine().chequeTransition({
      chequeId: String(chequeId),
      from,
      to,
      direction,
      reason: o.reason || null,
    }, o);
    if (!result || result.ok !== true) {
      throw new Error('FINORA_CHEQUE_TRANSITION_FAILED: ' + JSON.stringify(result || {}).slice(0, 200));
    }
    return result;
  }

  // پیش‌بینی محلی فقط برای UX است؛ تصمیم نهایی با سرور است.
  function canChangeStatus(from, to, direction) {
    try {
      return engine().chequeTransitionAllowed(from, to, toServerDirection(direction)) === true;
    } catch (e) {
      return false; // موتور نیست ⇒ «نمی‌دانم» را «مجاز» نمی‌خوانیم
    }
  }

  // آیا این چک ویرایش آزاد دارد؟ پس از تعیین‌تکلیف، هیچ.
  function isChequeEditable(value) {
    const record = value && typeof value === 'object' ? value : {status:value};
    // پس از ساخت سند موقت، مبلغ/طرف‌حساب/سررسید در سند ثبت‌شده نیز منعکس است؛
    // تا وقتی RPC ویرایش سند وجود ندارد، تغییر یا حذف منبع باید fail-closed باشد.
    const linkedStatuses = ['draft','submitted','reviewed','posted','reversed'];
    const accountingStatus = String(record.accountingStatus || record.accounting_status || '').toLowerCase();
    const documentStatus = String(record.documentStatus || record.document_status || '').toLowerCase();
    if (record.journalVoucherId || record.journal_voucher_id
        || linkedStatuses.includes(accountingStatus)
        || linkedStatuses.includes(documentStatus)) return false;
    return !record.status || record.status === 'registered';
  }

  // فیلدهایی که ویرایششان وضعیت را تغییر نمی‌دهد و مجاز است
  const EDITABLE_FIELDS = ['contactId', 'contactName', 'sayad_id', 'bank', 'amount', 'due_date'];

  function applyEditableFields(record, form) {
    if (!isChequeEditable(record)) {
      throw new Error('FINORA_CHEQUE_LOCKED: چک دارای سند یا تعیین‌تکلیف‌شده قابل بازنویسی نیست');
    }
    const out = Object.assign({}, record);
    for (const f of EDITABLE_FIELDS) {
      if (form[f] !== undefined) out[f] = form[f];
    }
    // وضعیت هرگز از فرم گرفته نمی‌شود
    out.status = record.status || 'registered';
    return out;
  }

  root.FinoraChequeAdapter = {
    initialChequeRecord,
    changeChequeStatus,
    canChangeStatus,
    toServerDirection,
    isChequeEditable,
    applyEditableFields,
    EDITABLE_FIELDS,
  };
})(typeof window !== 'undefined' ? window : globalThis);
