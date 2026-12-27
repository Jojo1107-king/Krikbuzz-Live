import { expect, test } from '@playwright/test'

test('homepage and demo match centre load live database data', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: /the match, one delivery/i })).toBeVisible()

  await page.goto('/match/demo')
  await expect(page.getByText(/Live match|Match complete/)).toBeVisible()
  await expect(page.getByText('Ball-by-ball')).toBeVisible()
  await expect(page.getByText('Fan chat')).toBeVisible()
  await expect(page.getByText('Ask the Match')).toBeVisible()

  await expect
    .poll(async () => {
      const response = await page.request.get('http://localhost:4000/api/matches/demo')
      return response.status()
    })
    .toBe(200)
})

test('login routes and mobile navigation do not overflow', async ({ page }) => {
  await page.goto('/login')
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible()

  await page.goto('/signup')
  await expect(page.getByRole('heading', { name: 'Create your fan account' })).toBeVisible()

  await page.goto('/match/demo')
  const dimensions = await page.evaluate(() => ({
    documentWidth: document.documentElement.scrollWidth,
    viewportWidth: document.documentElement.clientWidth,
  }))
  expect(dimensions.documentWidth).toBeLessThanOrEqual(dimensions.viewportWidth)
})

test('real signup, logout, login and protected controls work', async ({ page }) => {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`
  const email = `phase11-${suffix}@example.com`
  await page.goto('/signup')
  await page.getByLabel('Name').fill('Phase Eleven Fan')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill('StrongPassword123!')
  await page.getByRole('button', { name: 'Create account' }).click()

  await expect(page).toHaveURL(/\/match\/demo/)
  const accountButton = page.getByRole('button', { name: 'Log out' })
  await expect(accountButton).toBeVisible()
  await accountButton.click()
  await expect(page.getByRole('link', { name: /Login/ })).toBeVisible()

  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill('StrongPassword123!')
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page).toHaveURL(/\/match\/demo/)
})

test('unknown routes return to homepage', async ({ page }) => {
  await page.goto('/not-a-real-route')
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('heading', { name: /the match, one delivery/i })).toBeVisible()
})
