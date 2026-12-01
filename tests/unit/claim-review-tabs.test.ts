import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect,it } from 'vitest';
import { ClaimReviewTabs } from '../../src/components/finance/ClaimReviewTabs';

it('points each claim tab at its panel and exposes only the selected tab to the tab key',()=>{
    const html=renderToStaticMarkup(createElement(ClaimReviewTabs,{current:'accounts',onChange:()=>{}}));
    for(const tab of ['lines','accounts','month']) expect(html).toContain(`aria-controls="claim-panel-${tab}"`);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html).toContain('id="claim-tab-accounts" aria-controls="claim-panel-accounts" aria-selected="true" tabindex="0"');
});
