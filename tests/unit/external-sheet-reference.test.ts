import { describe, expect, it } from 'vitest';
import { requiresExternalSheetNumber, normalizeSheetNumber } from '../../src/utils/externalSheetReference';
describe('external sheet reference',()=>{
 it('requires the supported labs only',()=>{
  expect(requiresExternalSheetNumber('Allstars')).toBe(true);
  expect(requiresExternalSheetNumber('Dr.M Lab')).toBe(true);
  expect(requiresExternalSheetNumber('Harmony Lab')).toBe(false);
 });
 it('normalizes Arabic digits and rejects missing or invalid identifiers',()=>{
  expect(normalizeSheetNumber(' ٦١٤ ')).toBe('614');
  for(const value of ['','0','-1','1.5','1e3','12-3']) expect(()=>normalizeSheetNumber(value)).toThrow();
 });
});
