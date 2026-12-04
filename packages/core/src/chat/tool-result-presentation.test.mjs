import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectToolSearchQueries, collectToolSearchSources, defaultToolSoftWrap, parseToolTraceCalls,
  resolveToolResultCategory, toolSearchIconLimit, toolSearchSiteLabel, toolSearchSiteRowLimit, toolTraceSearchSites,
} from './tool-result-presentation.ts';
import { createToolDetailCache } from './tool-detail-cache.ts';

test('a search merges query and queries without altering operators or reusing a different call', () => {
  const search = {
    query: ' site:edu.cn 能源年报 ',
    queries: ['site:edu.cn 能源年报', 'site:gov.cn 能源年报', '电力 "能源 安全"'],
  };
  assert.deepEqual(collectToolSearchQueries(search, { action: { queries: search.queries } }), [
    'site:edu.cn 能源年报', 'site:gov.cn 能源年报', '电力 "能源 安全"',
  ]);
  assert.deepEqual(collectToolSearchQueries({ queries: ['独立的下一次搜索'] }), ['独立的下一次搜索']);
  assert.equal(resolveToolResultCategory({ type: 'web_search_call', input: { action: { type: 'open_page', url: 'https://example.org/article' } } }), 'web_read');
  assert.equal(resolveToolResultCategory({ type: 'deepseek_read_url', input: { url: 'https://example.org/article' } }), 'web_read');
  assert.equal(resolveToolResultCategory({ type: 'web_search_call', input: search }), 'web_search');
});

test('fifty sites remain available, repeated articles preserve counts, and icons are explicit', () => {
  const results = Array.from({ length: 50 }, (_, index) => ({
    url: `https://site${index}.example.org/article`,
    title: index === 1 ? '' : `政策文件 ${index}`,
  }));
  const favicon = 'https://cdn.example.org/site0.png';
  const articles = [
    { ...results[0], favicon: { url: favicon } }, ...results.slice(1),
    { url: 'https://www.site0.example.org/second-article?edition=current', title: '第二篇文章' },
    { ...results[0], title: '重复' },
    { url: 'javascript:alert(1)', title: '无效链接' },
  ];
  const calls = parseToolTraceCalls(JSON.stringify({ tool_calls: [{
    tool_call_id: 'search-1', name: 'web_search', status: 'completed',
    source_icons: [{ url: results[0].url, favicon_url: favicon }],
    output_presentation: { sources: articles.slice(0, 8) },
  }] }));
  const sites = toolTraceSearchSites(calls[0], JSON.stringify({ results: articles }));
  assert.equal(sites.length, 50);
  assert.equal(sites[0].sources.length, 2);
  assert.equal(sites[0].iconURL, favicon);
  assert.deepEqual(sites[0].sources.map(({ title }) => title), ['政策文件 0', '第二篇文章']);
  assert.equal(sites[1].sources[0].title, '');
  assert.equal(sites[1].iconURL, undefined);
  assert.equal(toolSearchSiteLabel(sites[0]), 'site0.example.org');
  assert.equal(toolSearchSiteLabel(sites[1]), 'site1.example.org');
  assert.equal(toolSearchSiteLabel(sites[2]), '政策文件 2');
  assert.equal(sites.at(-1).hostname, 'site49.example.org');
  assert.equal(collectToolSearchSources(articles).some(({ url }) => url === favicon), false);
  assert.equal(toolSearchSiteRowLimit(315), 5);
  assert.equal(toolSearchSiteRowLimit(740), 6);
  assert.equal(toolSearchIconLimit(315), 3);
  assert.equal(toolSearchIconLimit(740), 8);
});

test('institutional subdomains remain independent sites', () => {
  const sites = toolTraceSearchSites({ output: JSON.stringify({ results: [
    { url: 'https://digital.nhs.uk/article' }, { url: 'https://england.nhs.uk/article' },
    { url: 'https://www.digital.nhs.uk/another' },
  ] }) });
  assert.deepEqual(sites.map((site) => [site.hostname, site.sources.length]), [['digital.nhs.uk', 2], ['england.nhs.uk', 1]]);
});

test('code and aligned output scroll by default while ordinary long text wraps', () => {
  assert.equal(defaultToolSoftWrap('print(1)', 'code'), false);
  assert.equal(defaultToolSoftWrap('NAME    STATUS\njob1    OK\njob2    FAILED'), false);
  assert.equal(defaultToolSoftWrap('自然语言长段落和长参数'.repeat(50), 'input'), true);
});

test('tool detail cache preserves raw data and bounds its retained payloads', () => {
  const cache = createToolDetailCache();
  for (let index = 0; index < 13; index++) {
    cache.set(String(index), { inputJSON: '  {"command":"ls"}\n', outputJSON: '', errorJSON: '' });
  }
  cache.set('huge', { inputJSON: '', outputJSON: 'a'.repeat(1024 * 1024), errorJSON: '' });
  assert.equal(cache.get('0'), undefined);
  assert.equal(cache.get('12').inputJSON, '  {"command":"ls"}\n');
  assert.equal(cache.get('huge'), undefined);
});
