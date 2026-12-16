/** Change the UI language through the status bar and wait for the applied selection. */
export async function selectLanguage(page, code) {
  const button = page.getByTestId('lang-toggle-btn');
  if (await page.locator('html').getAttribute('lang') !== code) {
    await button.click();
    await page.getByTestId('lang-opt-' + code).click();
  }
  await page.waitForFunction(lang => document.documentElement.lang === lang, code, { timeout: 3000 });
  if ((await button.innerText()).split(/\s/)[0] !== code.toUpperCase()) throw new Error('Language indicator did not update to ' + code);
}
