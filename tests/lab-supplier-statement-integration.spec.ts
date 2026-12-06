import { expect, test } from '@playwright/test';

test('supplier statement opens reconciliation and prints without claim badges', async ({page}) => {
    const api='http://127.0.0.1:54321';
    test.skip(process.env.VITE_SUPABASE_URL!==api,'Uses the offline, loopback Supabase fixture');
    const supplier='qa-supplier';
    const orderDate='2026-12-03';
    const orders=[
        {id:'qa-linked-order',case_id:'QA-LINKED',patient_name:'Linked QA',lab_cost:300},
        {id:'qa-unlinked-order',case_id:'QA-UNLINKED',patient_name:'Unlinked QA',lab_cost:200},
    ].map(order=>({
        ...order,supplier_id:supplier,total_price:0,cost:order.lab_cost,lab_cost:order.lab_cost,created_at:'2026-11-30T00:00:00Z',
        actual_delivery_date:orderDate,delivery_date:orderDate,production_status:'final_delivered',issue_state:'none',
        is_deleted:false,order_items:[],order_comments:[],
    }));
    await page.route(`${api}/**`,async route=>{
        const url=new URL(route.request().url());
        let result:unknown=[];
        switch (url.pathname.split('/').at(-1)) {
            case 'users':
                if (url.searchParams.has('auth_id')) result={id:'qa-user',auth_id:'qa-auth',username:'Sleem',name:'Local QA',role:'admin',is_active:true};
                break;
            case 'suppliers':
                result=[{id:supplier,name:'QA Lab',supplier_type:'external_lab',phone:'01000000444',is_active:true}];
                break;
            case 'orders':
                result=orders;
                break;
            case 'lab_claim_lines':
                result=[{id:'qa-line',claim_id:'qa-claim',matched_order_id:orders[0].id,claimed_amount:300,line_no:1,raw_text:{}}];
                break;
            case 'lab_claims':
                result=[{id:'qa-claim',lab_id:supplier,period:'2026-11-01',status:'reviewed'}];
                break;
            case 'lab_claim_latest_decisions':
                result=[{line_id:'qa-line',decision:'accept',decided_amount:300}];
                break;
            case 'financial_obligations':
                result=orders.map(order=>({
                    id:order.id+'-due',order_id:order.id,adjustment_id:null,trigger_type:'external_lab_ready',trigger_date:orderDate,
                    gross_amount:order.lab_cost,adjustment_amount:0,net_amount:order.lab_cost,allocated_amount:0,
                    remaining_amount:order.lab_cost,status:'unpaid',source:'order',notes:null,
                }));
                break;
        }
        await route.fulfill({json:result,headers:{'content-range':'0-0/0'}});
    });
    await page.addInitScript(()=>{
        localStorage.setItem('sb-127-auth-token',JSON.stringify({
            access_token:'offline-test-session',refresh_token:'offline-test-refresh',token_type:'bearer',
            expires_at:Math.floor(Date.now()/1000)+3600,
            user:{id:'qa-auth',aud:'authenticated',email:'qa@local.test'},
        }));
    });

    await page.goto(`/accounts?tab=suppliers&mode=detail&entity=${supplier}&period=2026-12&reconcile=1`,{waitUntil:'domcontentloaded'});
    const reconciliation=page.getByRole('region',{name:'مطابقة الحساب',exact:true});
    await expect(reconciliation.getByText('رصيد كشف الحساب متطابق تماماً مع دفتر الالتزامات المالية لهذه الفترة.')).toBeVisible();
    const linkedRow=page.getByRole('row').filter({hasText:'QA-LINKED'});
    const unlinkedRow=page.getByRole('row').filter({hasText:'QA-UNLINKED'});
    const badge=linkedRow.locator('[aria-label="مطالبة نوفمبر 2026"]');
    await expect(badge).toBeVisible();
    await expect(unlinkedRow).toBeVisible();
    await expect(unlinkedRow.locator('[aria-label^="مطالبة"]')).toHaveCount(0);

    await page.emulateMedia({media:'print'});
    await expect(badge).toBeHidden();
    await expect(reconciliation).toBeHidden();
});
