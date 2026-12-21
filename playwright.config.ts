import { defineConfig, devices } from '@playwright/test';

// The built page, served from a sub-path as on GitHub Pages, in three browser engines and two
// emulated phones (screen size and touch only: this is not a test on real devices).
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 90_000,
  workers: 1, // audio load of parallel pages would disturb each other
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:4180/anode-studio/', locale: 'en-US', acceptDownloads: true },
  webServer: { command: 'npx vite preview --base /anode-studio/ --port 4180 --strictPort', url: 'http://localhost:4180/anode-studio/', reuseExistingServer: false },
  projects: [ // touch.spec needs a touch screen
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } }, testIgnore: /touch\.spec/ },
    // On a Mac without a Firefox profile folder, Playwright's Firefox may not start: set FIREFOX_HOME
    // to an empty folder that contains Library/Application Support.
    { name: 'firefox', use: { ...devices['Desktop Firefox'], ...(process.env.FIREFOX_HOME ? { launchOptions: { env: { ...process.env, HOME: process.env.FIREFOX_HOME, CFFIXED_USER_HOME: process.env.FIREFOX_HOME } as Record<string, string> } } : {}) }, testIgnore: /touch\.spec/ },
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, testIgnore: /touch\.spec/ },
    { name: 'phone-chromium', use: { ...devices['Pixel 7'] }, testMatch: /(start|touch)\.spec/ },
    { name: 'phone-webkit', use: { ...devices['iPhone 15'] }, testMatch: /(start|touch)\.spec/ },
  ],
});
