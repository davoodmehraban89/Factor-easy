import fs from 'node:fs';
const ui=fs.readFileSync('js/ui.js','utf8');
const contacts=fs.readFileSync('js/contacts.js','utf8');
const commerce=fs.readFileSync('js/commercial-rnd.js','utf8');
const html=fs.readFileSync('index.html','utf8');
const purchase=fs.readFileSync('js/purchases.js','utf8');
function ok(v,m){if(!v)throw new Error(m);}
ok(ui.includes("['فاکتور فروش','view-invoices'"),'Commerce must expose the implemented sales workspace.');
ok(ui.includes("['فاکتور خرید','view-purchases'"),'Commerce must expose the implemented purchase workspace.');
ok(contacts.includes("FINORA_QUICK_CONTACT_ROLE"),'Quick contact must preserve customer/supplier context.');
ok(commerce.includes("openQuickContactModal('supplier')"),'Purchase must support quick supplier creation.');
ok(commerce.includes('downloadInvoiceItemsExcelTemplate')&&commerce.includes('purDownloadExcelTemplate'),'Both invoice imports need downloadable templates.');
ok(commerce.includes("FACTORY_PRESERVE=new Set(['companies','settings'])"),'Factory reset must preserve company/settings.');
ok(commerce.includes('skippedLegacy')&&commerce.includes('companies.length===1'),'Factory reset must isolate active-company data and skip ambiguous legacy rows in multi-company mode.');
ok(commerce.includes("company.accountingTemplate=''")&&commerce.includes("company.activityType=''"),'Factory reset must restart accounting setup.');
ok(html.includes('js/commercial-rnd.js'),'Commerce slice must be loaded.');
ok(!html.includes('🧾 فاکتور فروش</button>')&&!html.includes('🛒 فاکتور خرید</button>'),'Invoice form must not duplicate sale/purchase shortcut buttons beside the document heading.');
ok(!fs.readFileSync('js/ux-hardening-r2.js','utf8').includes('finora-commerce-toolbar'),'Invoice workspace must not duplicate sale/purchase/pre-invoice workflow buttons above the form.');
ok(['sale','purchase','pre_invoice','contract_statement'].every(v=>commerce.includes('<option value="'+v+'"')),'Context-specific document selectors must retain existing purchase and sales document types.');
// این گیت قبلاً «ثبت خودکار خرید» را الزام می‌کرد، یعنی همان رفتاری که خرید را
// با سند مرورگری و پیش از تأیید سرور «قطعی» می‌کرد. قرارداد فعلی (مرحلهٔ ۳):
// ذخیرهٔ عادی = پیش‌نویس + سند موقت با تأیید سرور، و قطعی‌سازی اقدام جداست.
ok(!purchase.includes("jePostSourceRecord('purchase',record)"),
  'Purchase save must not post a voucher in the browser; it saves a draft and finalize is a separate action.');
ok(purchase.includes('purchasePersistDraft(')&&purchase.includes("mode:'draft'"),
  'Purchase save must persist a draft through the server contract (mode draft).');
ok(purchase.includes('async function finalizePurchaseDocument('),
  'Purchase finalize must be a separate explicit action.');
console.log('Commercial R&D invariants passed.');
