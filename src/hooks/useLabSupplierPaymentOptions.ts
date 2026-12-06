import { useEffect, useState } from 'react';
import { loadLabSupplierPaymentOptions, type SupplierPaymentOptions } from '../services/supabase/labSupplierPayments';

export function useLabSupplierPaymentOptions(labId: string | undefined, sourcesOnly = false) {
    const [result,setResult] = useState<{labId:string; data?:SupplierPaymentOptions; error?:string}>();
    const [revision,setRevision] = useState(0);
    useEffect(() => {
        if (!labId) return;
        let active = true;
        loadLabSupplierPaymentOptions(labId,sourcesOnly).then(
            data => { if (active) setResult({labId,data}); },
            error => { if (active) setResult({labId,error:error instanceof Error ? error.message : 'تعذر تحميل خيارات السداد'}); },
        );
        return () => { active=false; };
    },[labId,sourcesOnly,revision]);
    return {
        status:result?.labId===labId?result:undefined,
        refresh:() => { setResult(undefined); setRevision(value=>value+1); },
    };
}
