import assert from 'node:assert/strict';

// Run against the production frontend. All data and writes stay inside this test tab.
export async function verifyManualLoading(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const user = { id: 'test', name: 'Reader', tier: 'M8', status: 'active', role: 'super_admin' };
  const asset = '/api/files/knowledge-assets/fixture.png';
  const chapters = Array.from({ length: 32 }, (_, i) => ({
    id: `c${i}`, module: 'M1', section_no: `1.${i + 1}`, title: `Lesson ${i + 1}`,
    sort_order: i, is_public: true, materials: [], version: 1, updated_at: null,
    html: i === 31 ? `<img src="${asset}" alt="fixture">` : '<p>GMV</p>'.repeat(15),
  }));
  let requests = 0;
  let saved;
  try {
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/auth/me') return route.fulfill({ json: { user } });
      if (path === '/api/manual') return route.fulfill({ json: { user, chapters } });
      if (path === asset) {
        requests++;
        return route.fulfill({ contentType: 'image/png', body: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') });
      }
      if (path === '/api/admin/chapters/c0/content') {
        saved = route.request().postDataJSON().html;
        return route.fulfill({ json: { version: 2, re_pending: 0 } });
      }
      return route.abort();
    });
    await page.goto(base + '/manual');
    const image = page.getByAltText('fixture');
    await image.waitFor({ state: 'attached' });
    await page.waitForLoadState('networkidle');
    assert.equal(requests, 0, 'A distant, image-only lesson must not fetch during initial rendering');
    const first = page.locator('[data-chapter="c0"]');
    await first.locator('.term-hl').first().waitFor();
    await first.getByRole('button', { name: '编辑' }).click();
    const editor = first.locator('[contenteditable="true"]');
    await editor.waitFor();
    assert.equal(await editor.locator('.term-hl').count(), 0);
    await editor.fill('Updated ROI');
    const draft = await editor.innerHTML();
    await page.locator('.edit-float .primary').click();
    await page.getByText('已保存 v2').waitFor();
    assert.equal(saved, draft);
    assert.doesNotMatch(saved, /term-hl|mat-anchor/);
    await page.locator('.edit-float .danger').click();
    await first.locator('.term-hl', { hasText: 'ROI' }).waitFor();
    assert.equal(requests, 0);
    await image.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector('img[alt="fixture"]')?.naturalWidth > 0);
    assert.equal(requests, 1);
  } finally {
    await page.close();
  }
}
