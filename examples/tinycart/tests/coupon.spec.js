import { test, expect } from '@playwright/test';

test('SAVE10 coupon takes 10% off the cart total', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('total')).toHaveText('£50.00');
  await page.getByLabel('Coupon').fill('save10');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('status')).toHaveText('Applied SAVE10');
  await expect(page.getByTestId('total')).toHaveText('£45.00', { timeout: 2000 });
});
