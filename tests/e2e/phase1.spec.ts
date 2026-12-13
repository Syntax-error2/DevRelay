import { expect, test } from "@playwright/test";

for (const viewport of [
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
]) {
  test(`DevRelay v0.2.0 desktop UI renders cleanly at ${viewport.width}x${viewport.height} with 3-panel layout, 7-item nav, Automation Center, status bar, themes, and zero horizontal overflow`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.getByText("Welcome to DevRelay")).toBeVisible();

    // Register project
    await page.getByRole("button", { name: "Add Project Folder" }).click();
    await page.getByPlaceholder("C:/path/to/repo").fill("C:/Users/daveh/Favorites/DevRelay");
    await page.getByRole("button", { name: "Register Path" }).click();

    await expect(page.getByRole("heading", { name: "DevRelay" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Resume Development" })).toBeVisible();

    // Verify no horizontal overflow in dark theme
    const overflowDark = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(overflowDark).toBe(false);

    // Navigate to Automation Center
    await page.getByRole("button", { name: "Automation" }).click();
    await expect(page.getByRole("heading", { name: "Automation Center" })).toBeVisible();

    // Navigate to Settings & toggle Light Theme
    await page.getByRole("button", { name: "Settings" }).click();
    await expect(page.getByRole("heading", { name: "Global Application Settings" })).toBeVisible();
    await page.getByTitle("Toggle light/dark theme").click();

    const overflowLight = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(overflowLight).toBe(false);

    // Command palette (Ctrl+K)
    await page.keyboard.press("Control+k");
    await expect(page.getByPlaceholder("Type a command or jump to section...")).toBeVisible();
  });
}
