import { expect, test } from '@playwright/test';

test('payment form previews and confirms a closed claim once', async ({page}) => {
    const api='http://127.0.0.1:54321';
    test.skip(process.env.VITE_SUPABASE_URL!==api,'Uses the offline, loopback Supabase fixture');
    const requests:{name:string;body:unknown}[]=[];
    const supplier='qa-supplier';
    const claim='qa-claim';
    const cashbox='qa-cashbox';
    const plan={
        applied:1300,reused:0,unallocated:0,blocked:null,
        allocations:[
            {id:'qa-obligation-november',orderId:'qa-order-november',label:'QA-NOV',date:'2026-11-30',amount:300,remaining:0},
            {id:'qa-obligation-december',orderId:'qa-order-december',label:'QA-DEC',date:'2026-12-03',amount:1000,remaining:0},
        ],
    };
    await page.route(`${api}/**`,async route=>{
        const request=route.request();
        const url=new URL(request.url());
        const name=url.pathname.split('/').at(-1);
        let result:unknown=[];
        if (name==='users'&&url.searchParams.has('auth_id')) {
            result={id:'qa-user',auth_id:'qa-auth',username:'Sleem',name:'Local QA',role:'admin',is_active:true};
        } else if (name==='suppliers') {
            result=[{id:supplier,name:'QA Lab',supplier_type:'external_lab',phone:'01000000444',is_active:true}];
        } else if (name==='cashboxes') {
            result=[{id:cashbox,name:'QA Bank',type:'bank',is_active:true,fee_enabled:false,opening_balance:0}];
        } else if (name==='lab_supplier_payment_options') {
            result={sources:[],orders:[],claims:[{id:claim,period:'2026-11-01',locked:true,remaining:1300}]};
        } else if (name==='preview_lab_supplier_payment'||name==='record_lab_supplier_payment') {
            requests.push({name,body:request.postDataJSON()});
            result=plan;
        }
        await route.fulfill({json:result,status:200,headers:{'content-range':'0-0/0'}});
    });
    await page.addInitScript(()=>{
        localStorage.setItem('sb-127-auth-token',JSON.stringify({
            access_token:'offline-test-session',refresh_token:'offline-test-refresh',token_type:'bearer',
            expires_at:Math.floor(Date.now()/1000)+3600,
            user:{id:'qa-auth',aud:'authenticated',email:'qa@local.test'},
        }));
    });
    await page.goto(`/finance/ledgers?supplier=${supplier}&claim=${claim}`,{waitUntil:'domcontentloaded'});
    await expect(page.getByLabel('طريقة السداد')).toHaveValue('claim');
    await expect(page.getByLabel('المطالبة',{exact:true})).toHaveValue(claim);
    await page.getByLabel('المبلغ المدفوع الآن').fill('1300');
    await page.getByLabel('الصندوق',{exact:true}).selectOption(cashbox);
    await page.getByRole('button',{name:'معاينة السداد',exact:true}).click();

    const preview=page.getByLabel('معاينة السداد',{exact:true});
    await expect(preview.getByRole('listitem').filter({hasText:'QA-NOV'})).toContainText('300');
    await expect(preview.getByRole('listitem').filter({hasText:'QA-DEC'})).toContainText('1,000');
    expect(requests).toEqual([{name:'preview_lab_supplier_payment',body:{
        p_lab:supplier,p_mode:'claim',p_claim:claim,p_orders:[],p_cash:1300,p_source:null,p_credit:null,p_reuse:0,
    }}]);
    await preview.getByRole('button',{name:'تأكيد السداد'}).click();
    await expect(page.getByText('تم تسجيل السداد وتخصيصه',{exact:true})).toBeVisible();
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({name:'record_lab_supplier_payment',body:{
        p_lab:supplier,p_claim:claim,p_cash:1300,p_cashbox:cashbox,p_preview:plan,
    }});
});
