import { expect,it } from 'vitest';
import {createTryInDraft} from '../../src/lib/invoiceTryInDraft';
it('keeps the try-in supplier separate and never posts money',()=>{
 const draft=createTryInDraft('existing-case','try-in-lab',100);
 expect(draft).toEqual({orderId:'existing-case',supplierId:'try-in-lab',amount:100,label:'تراي إن',postingStatus:'draft'});
});
it('rejects missing cases and invalid amounts',()=>{
 for(const amount of [0,-1,NaN,Infinity,1.123]) expect(()=>createTryInDraft('case','lab',amount)).toThrow();
 expect(()=>createTryInDraft('','lab',100)).toThrow();
});
