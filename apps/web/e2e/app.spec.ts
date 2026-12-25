import { expect, test } from "@playwright/test";

// Runs against the stack after the demo simulator has posted its traffic (docker compose --profile seed run --rm simulator).
// It can run again on the same database: a watch it already made is refused as a duplicate, which the test accepts.
test.describe.configure({ mode: "serial" });

test("pages send security headers", async ({ request }) => {
  const res = await request.get("/");
  expect(res.headers()["x-frame-options"]).toBe("DENY");
  expect(res.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
});

test("the dashboard ranks ports by expected wait, and a port page shows its forecast, note, charts and queue", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Port congestion, India" })).toBeVisible();
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(8);
  await expect(rows.first()).toContainText("Mundra");
  await expect(rows.first()).toContainText("Congested");
  await expect(page.getByRole("img", { name: "Map of the ports and their congestion level" })).toBeVisible();

  await rows.first().getByRole("link", { name: "Mundra" }).click();
  await expect(page.getByRole("heading", { name: "Mundra" })).toBeVisible();
  await expect(page.getByText("Outlook for exporters")).toBeVisible();
  await expect(page.getByText(/A ship arriving at Mundra now should wait about \d+ h/)).toBeVisible();
  await expect(page.getByRole("img", { name: "Median anchorage wait by day of berthing" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Ships waiting at anchor by hour" })).toBeVisible();
  await expect(page.locator("tbody tr").first().getByRole("cell").first()).toHaveText("1");
});

test("a ship picked from the queue is watched, and the watch is listed", async ({ page }) => {
  await page.goto("/ports/INMUN");
  const mmsi = (await page.locator("tbody tr").first().getByRole("link").textContent())!.trim();
  await page.locator("tbody tr").first().getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/watches\\?mmsi=${mmsi}`));
  await expect(page.getByLabel("Ship MMSI")).toHaveValue(mmsi);
  await page.getByLabel("Label").fill("Browser test booking");
  await page.getByLabel("Alert after (hours)").fill("2");
  await page.getByRole("button", { name: "Add watch" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Watching|already watch/ })).toBeVisible();
  await expect(page.getByRole("cell", { name: `Ship ${mmsi}` })).toBeVisible();
});

test("an alert for the watched ship appears", async ({ page }) => {
  await expect(async () => {
    await page.goto("/alerts");
    await expect(page.getByText(/has waited \d+ h at Mundra/).first()).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
});
