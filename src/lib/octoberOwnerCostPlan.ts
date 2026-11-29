export type OctoberCostRow = {
    lineNo: number;
    caseId: string;
    oldLab: number;
    oldOrder: number;
    newLab?: number;
    newOrder?: number;
    component?: number;
    payableDelta: number;
    status: 'ready' | 'decision';
    effect: string;
};

// Owner-confirmed October 2026 scope. Old amounts were verified on the isolated restore.
// Patient names come from the claim lines and are never embedded here.
export const octoberOwnerCostPlan: Readonly<Record<string, readonly OctoberCostRow[]>> = {
    'harmony lab': [
        {lineNo:4,caseId:'2020-260927-518',oldLab:500,oldOrder:500,payableDelta:0,status:'ready',effect:'تأكيد سطر مطالبة بصفر. لا يوجد مستحق معمل نشط. التكلفة التاريخية 500.'},
        {lineNo:8,caseId:'2005-260907-515',oldLab:400,oldOrder:400,payableDelta:0,status:'ready',effect:'تأكيد المكرر بصفر. المستحق 400 مخصص للسطر المقبول.'},
        {lineNo:18,caseId:'3003-261006-537',oldLab:1200,oldOrder:1200,newLab:1450,newOrder:1450,payableDelta:250,status:'ready',effect:'تعديل مرتبط +250 مع حفظ المخصص 1,200.'},
        {lineNo:19,caseId:'2029-260930-503',oldLab:450,oldOrder:450,newLab:450,newOrder:450,payableDelta:0,status:'ready',effect:'التكلفة مطابقة والمستحق 450 مخصص بالكامل.'},
        {lineNo:23,caseId:'3003-260910-527',oldLab:600,oldOrder:600,newLab:725,newOrder:725,payableDelta:125,status:'ready',effect:'تعديل مرتبط +125 لمطالبة أكتوبر مع حفظ مخصص سبتمبر 600.'},
        {lineNo:36,caseId:'2030-261001-501',oldLab:1000,oldOrder:1100,newLab:400,newOrder:500,payableDelta:400,status:'ready',effect:'مستحق إعادة +400. تكلفة التصميم 100 كما هي، وإجمالي الأوردر 500.'},
        {lineNo:37,caseId:'1013-261020-509',oldLab:800,oldOrder:800,newLab:800,newOrder:800,payableDelta:0,status:'ready',effect:'السطر الأساسي 800 مدفوع والتكلفة مطابقة.'},
        {lineNo:40,caseId:'6005-260810-505',oldLab:14400,oldOrder:14400,newLab:13920,newOrder:13920,payableDelta:-480,status:'ready',effect:'تعديل مرتبط −480 على نفس المستحق المدفوع. احفظ الأثر كفرق ظاهر ومنع أي تخصيص تلقائي.'},
        {lineNo:41,caseId:'2023-260902-505',oldLab:940,oldOrder:940,newLab:800,newOrder:800,payableDelta:-140,status:'ready',effect:'تعديل مرتبط −140 مع حفظ السداد ومنع التخصيص التلقائي.'},
        {lineNo:42,caseId:'1013-261020-509',oldLab:800,oldOrder:800,payableDelta:0,status:'ready',effect:'تأكيد المكرر بصفر. السطر الأساسي 800.'},
        {lineNo:43,caseId:'2030-261001-501',oldLab:1000,oldOrder:1100,payableDelta:0,status:'ready',effect:'تأكيد السطر المشطوب بصفر. قرار الإعادة ظاهر في سطر منفصل.'},
    ],
    'dr.m lab': [
        {lineNo:1,caseId:'2008-260927-525',oldLab:960,oldOrder:960,newLab:480,newOrder:480,payableDelta:-480,status:'ready',effect:'تعديل مرتبط −480 مع حفظ السداد ومنع التخصيص التلقائي.'},
        {lineNo:2,caseId:'1517-261005-518',oldLab:250,oldOrder:250,component:50,payableDelta:50,status:'ready',effect:'مستحق تراي إن مستقل لـDr.M بقيمة 50. الفاينال يظل 250 لهارموني.'},
        {lineNo:5,caseId:'1517-261013-519',oldLab:1000,oldOrder:1000,component:100,payableDelta:100,status:'ready',effect:'مستحق تراي إن مستقل لـDr.M بقيمة 100. الفاينال يظل 1,000 لهارموني.'},
        {lineNo:6,caseId:'1517-261018-520',oldLab:960,oldOrder:960,newLab:960,newOrder:960,component:960,payableDelta:960,status:'ready',effect:'استعادة مكوّن تكلفة الإعادة إلى 960. التكلفة الأساسية بالفعل 960 ولا يوجد مستحق إعادة نشط.'},
    ],
    allstars: [],
};
