// Isolated review copies. All writes target the working book only.
(function(){
  const kinds={invoices:'فروش',purchases:'خرید',journalVouchers:'سند حسابداری',cheques:'چک',payments:'دریافت و پرداخت',expenses:'هزینه'};
  const fmt=value=>value==null?'—':Number(value).toLocaleString('fa-IR');
  function element(tag,text){
    const node=document.createElement(tag);
    if(text!=null)node.textContent=text;
    return node;
  }
  window.openFinoraWorkingBook=async function(){
    if(!currentUser||document.getElementById('finora-working-book'))return;
    const owner=currentUser.id, company=afCompanyId();
    const dialog=element('dialog');
    dialog.id='finora-working-book';
    dialog.style.cssText='margin:auto;padding:20px;width:min(960px,96vw);max-height:88vh;overflow:auto;border:1px solid #94a3b8;border-radius:12px';
    const title=element('h2','دفتر کاری — '+(getMyCompanies().find(c=>c.id===company)?.name||''));
    const close=element('button','بستن');close.className='btn btn-secondary';close.onclick=()=>dialog.close();
    const note=element('p','اسناد این دفتر موقت‌اند. حذف و بازیابی هر نسخه فقط در همین دفتر انجام می‌شود.');
    const feedback=element('p','در حال دریافت دفتر کاری…');feedback.setAttribute('role','status');
    const filter=element('button','نمایش حذف‌شده‌ها');filter.hidden=true;
    const list=element('div');
    dialog.append(title,close,note,feedback,filter,list);
    document.body.append(dialog);dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();
    const valid=()=>dialog.open&&currentUser?.id===owner&&afCompanyId()===company;
    let removed=false,busy=false,book;
    async function read(){
      if(busy||!valid())return;
      busy=true;filter.disabled=true;list.replaceChildren();
      feedback.textContent='در حال دریافت…';
      try{
        const result=await sb.from('finora_working_drafts').select('source_collection,source_id,status,snapshot').eq('book_id',book.id)
          .eq('removed',removed).order('source_collection').order('source_id');
        if(result.error)throw result.error;
        if(!valid())return;
        filter.hidden=false;filter.textContent=removed?'نمایش دفتر کاری':'نمایش حذف‌شده‌ها';
        feedback.textContent=fmt(result.data.length)+(removed?' نسخهٔ حذف‌شده':' سند موقت · صفر سند قطعی');
        for(const row of result.data){
          const s=row.snapshot,card=element('details'),head=element('summary',[kinds[row.source_collection],s.number||'',s.party||'',fmt(s.amount)].filter(Boolean).join(' · '));
          card.append(head,element('p','وضعیت دفتر کاری: موقت · تاریخ سند: '+(s.date||'—')+' · سررسید: '+(s.due||'—')));
          if(s.sourceStatus==='reversed'||s.sourceVoucherStatus==='reversed'||s.kind==='reversal')card.append(element('p','اصل این ردیف سابقهٔ برگشت دارد.'));
          if(s.description)card.append(element('p',s.description));
          for(const line of s.lines||[])card.append(element('p',[line.code,line.account,'بدهکار '+fmt(line.debit),'بستانکار '+fmt(line.credit)].join(' · ')));
          for(const item of s.items||[])card.append(element('p',[item.prodName||item.name||item.productName||item.desc||'قلم',item.qty??item.quantity,item.unit].filter(x=>x!=null).join(' · ')));
          const action=element('button',removed?'بازیابی نسخه':'حذف از دفتر کاری');
          action.className='btn btn-secondary';
          action.onclick=async()=>{
            if(busy||!valid()||!window.confirm(action.textContent+'؟'))return;
            busy=true;action.disabled=true;filter.disabled=true;
            try{
              const response=await sb.from('finora_working_drafts').update({removed:!removed}).eq('book_id',book.id)
                .eq('source_collection',row.source_collection).eq('source_id',row.source_id).eq('removed',removed).select('source_id').single();
              if(response.error||response.data?.source_id!==row.source_id)throw Error();
            }catch{
              feedback.textContent='تغییر تأیید نشد. دفتر را دوباره باز کنید و دسترسی را بررسی کنید.';return;
            }finally{busy=false;action.disabled=false;filter.disabled=false;}
            await read();
          };
          card.append(action);list.append(card);
        }
      }catch{if(valid())feedback.textContent='خواندن دفتر کاری کامل نشد. دوباره تلاش کنید.';}
      finally{busy=false;filter.disabled=false;}
    }
    filter.onclick=()=>{if(!busy){removed=!removed;void read();}};
    try{
      const result=await sb.from('finora_working_books').select('id').eq('owner_id',owner).eq('company_id',company).maybeSingle();
      if(result.error)throw result.error;
      if(!valid())return;
      book=result.data;
      if(!book){feedback.textContent='برای این شرکت دفتر کاری قابل دسترس نیست.';return;}
      await read();
    }catch{if(valid())feedback.textContent='دفتر کاری فعلاً در دسترس نیست.';}
  };
})();
