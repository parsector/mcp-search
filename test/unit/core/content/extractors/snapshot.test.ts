import { extractWithSpa } from '../../../../../src/core/content/extractors/spaExtractor';
import { withCall } from '../../../../../src/core/security/budget';

const url = 'https://fixture.test/';
const read = (html: string) => withCall(() => extractWithSpa('', { url }, html));

test('an inert worker snapshot uses the SPA cleanup, visible headings and text offsets', async () => {
  const words = 'Visible words. '.repeat(60).trim();
  const result = await read(`<!doctype html><html lang="en"><head><title>Fixture</title>
    <style>.hidden{display:none}</style></head>
    <body><nav>Links</nav><main><h1>Title</h1><p>${words}</p>
    <div class="hidden">invisible</div><script>document.body.innerText="mutated"</script>
    <h2>Next</h2><p><span>in</span>line</p></main><footer>Copyright</footer></body></html>`);
  expect(result.textContent).toBe(`Title ${words} Next inline`);
  expect(result.sectionPaths).toEqual(['Title', 'Next']);
  expect(result.textHeadings?.map(h => h.position)).toEqual([0, result.textContent.indexOf('Next')]);
  expect(result.title).toBe('Fixture');
  expect(result.lang).toBe('en');
});

test('the SPA minimum applies to worker snapshots without a second navigation', async () => {
  await expect(read('<main>tiny</main>')).rejects.toThrow('insufficient content');
});
