import { test, expect } from '@playwright/test';

test('public job details use the BikatTech layout and distinguish collected dates', async ({ page }) => {
  const opportunity = {
    id: 'job-1',
    category: 'job',
    status: 'published',
    source_url: 'https://careers.example.org/jobs/senior-software-engineer',
    first_seen_at: '2026-12-12T07:00:00.000Z',
    published_at_source: null,
    data: {
      title: 'Senior Software Engineer',
      company: 'Example Labs',
      location: 'Addis Ababa',
      job_type: 'Full-time',
      qualification: "Bachelor's degree in Computer Science",
      experience: '3+ years',
      vacancies: '2',
      deadline: 'December 20, 2026',
      overview: 'Build reliable software products for customers.',
      responsibilities: ['Design backend services', 'Review code'],
      requirements: ['Node.js experience', 'Strong SQL skills'],
      hashtags: ['NodeJS', 'SoftwareEngineering'],
    },
    apply: {
      emails: ['apply@example.org'],
      instructions: 'Include your CV and cover letter.',
    },
  };

  await page.route('**/api/public/opportunities*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [opportunity], total: 1 }),
    })
  );

  await page.goto('/');
  await expect(page.getByText('Collected', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Senior Software Engineer' }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: /Senior Software Engineer/ })).toBeVisible();
  for (const heading of [
    'Job Overview',
    'Key Responsibilities',
    'Requirements',
    'How to Apply',
  ]) {
    await expect(dialog.getByRole('heading', { name: heading })).toBeVisible();
  }
  await expect(dialog.getByText('🎓 Qualification')).toBeVisible();
  await expect(dialog.getByText('📅 Deadline')).toBeVisible();
  await expect(dialog.getByText('Email Subject: Application for Senior Software Engineer')).toBeVisible();
  await expect(
    dialog.getByRole('link', { name: 'apply@example.org' })
  ).toHaveAttribute(
    'href',
    'mailto:apply@example.org?subject=Application%20for%20Senior%20Software%20Engineer'
  );
  await expect(
    dialog.getByRole('link', { name: 'View Details ↗' })
  ).toHaveAttribute('href', opportunity.source_url);
  await expect(dialog.getByRole('link', { name: '@BikatTech' })).toHaveAttribute(
    'href',
    'https://t.me/BikatTech'
  );
});
