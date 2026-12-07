const { test, expect } = require("@playwright/test");
const { createServer } = require("node:http");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "..");

function appUrl(file) {
  return pathToFileURL(path.join(root, file)).href;
}

async function openNewProject(page, url = appUrl("index.html")) {
  await page.goto(url);
  await page.locator("#createProjectBtn").click();
  await page.waitForURL(/editor\.html\?project=/);
  return new URL(page.url()).searchParams.get("project");
}

async function setDeniedKey(page, key) {
  await page.evaluate((deniedKey) => {
    if (!window.originalStorageSet) {
      window.originalStorageSet = Storage.prototype.setItem;
    }
    Storage.prototype.setItem = function (name, value) {
      if (name === deniedKey) {
        throw new DOMException("Storage write denied by test", "QuotaExceededError");
      }
      return window.originalStorageSet.call(this, name, value);
    };
  }, key);
}

async function readProjectStorage(page) {
  return page.evaluate(() => Object.fromEntries(Object.entries(localStorage)
    .filter(([key]) => key.startsWith("projektik.project.") || key.startsWith("projektik.projects."))));
}

for (const action of ["Save", "Save Copy", "Save and Return"]) {
  test(`${action} preserves the original project on write failure and can retry`, async ({ page }) => {
    const id = await openNewProject(page);
    const projectUrl = page.url();
    const original = await readProjectStorage(page);
    await page.locator("#addLayerBtn").click();
    await setDeniedKey(page, action === "Save" ? `projektik.project.v1.${id}` : "projektik.projects.index.v1");

    if (action === "Save") {
      await page.keyboard.press("Control+s");
    } else if (action === "Save Copy") {
      await page.locator("#projectTitle").click();
      await page.locator("#saveAsProjectBtn").click();
    } else {
      page.once("dialog", (dialog) => dialog.accept());
      await page.locator("#homeDashboardBtn").click();
    }

    await expect(page.locator("#saveFailureMessage")).toContainText("Your edits are still in the editor");
    await expect(page.locator("#projectStatusChip")).toHaveText("Unsaved changes");
    expect(page.url()).toBe(projectUrl);
    expect(await readProjectStorage(page)).toEqual(original);
    expect(await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true);

    if (action === "Save") {
      const downloadEvent = page.waitForEvent("download");
      await page.locator("#exportBackupBtn").click();
      const backup = JSON.parse(await readFile(await (await downloadEvent).path(), "utf8"));
      expect(backup.layers).toHaveLength(1);
    }

    await setDeniedKey(page, null);
    await page.locator("#retrySaveBtn").click();
    if (action === "Save and Return") {
      await page.waitForURL(/index\.html$/);
    } else {
      await expect(page.locator("#saveRecovery")).toBeHidden();
      await expect(page.locator("#projectStatusChip")).toHaveText("All changes saved");
      await page.locator("#workspaceTabBtn").click();
      await expect(page.locator("#projectStatusChip")).toHaveText("All changes saved");
      await page.goto(appUrl("index.html"));
    }

    const storage = await readProjectStorage(page);
    const index = JSON.parse(storage["projektik.projects.index.v1"]);
    expect(index).toHaveLength(action === "Save Copy" ? 2 : 1);
    const savedId = index.find((project) => action === "Save Copy" ? project.id !== id : project.id === id).id;
    expect(JSON.parse(storage[`projektik.project.v1.${savedId}`]).layers).toHaveLength(1);
    const card = page.locator(`[data-project-id="${savedId}"]`);
    await card.hover();
    await card.getByRole("button", { name: "Open Project" }).click();
    await page.waitForURL(new RegExp(`editor\\.html\\?project=${savedId}$`));
    await expect(page.locator("#workspaceTree [data-entity-type='layer']")).toHaveCount(1);
  });
}

test("dashboard rejects invalid envelopes and opens legacy and re-exported projects", async ({ page }) => {
  await page.goto(appUrl("index.html"));
  const original = await readProjectStorage(page);
  const upload = (envelope) => page.locator("#importProjectInput").setInputFiles({
    name: "fixture.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(envelope))
  });
  for (const invalid of [[], { unrelated: true }, { project: {}, layers: [null] }]) {
    await upload(invalid);
    await expect(page.locator("#dashboardStatus")).toContainText("not a recognized PROJEKTIK project");
    expect(await readProjectStorage(page)).toEqual(original);
  }
  await upload({ schemaVersion: 999, project: { name: "Future project" } });
  await expect(page.locator("#dashboardStatus")).toContainText("unsupported PROJEKTIK format version");
  expect(await readProjectStorage(page)).toEqual(original);

  await upload({ project: { name: "Legacy import" }, output: { width: 800, height: 600 } });
  await page.waitForURL(/editor\.html\?project=/);
  await expect(page.locator("#projectTitle")).toHaveText("Legacy import");
  const exported = await page.evaluate(() => {
    const id = new URLSearchParams(location.search).get("project");
    return JSON.parse(window.ProjektikStore.exportProject(id));
  });
  expect(exported.schemaVersion).toBe(1);
  expect(exported.output.width).toBe(800);
  await page.goto(appUrl("index.html"));
  await upload(exported);
  await page.waitForURL(/editor\.html\?project=/);
  await expect(page.locator("#projectTitle")).toHaveText("Legacy import");
});

test("real projection popup keeps the scene and reconnects after editor departure", async ({ page }) => {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  const server = createServer(async (request, response) => {
    const file = path.resolve(root, "." + new URL(request.url, "http://localhost").pathname);
    const type = types[path.extname(file)];
    if (!file.startsWith(root + path.sep) || !type) {
      response.writeHead(404).end();
      return;
    }
    try {
      const content = await readFile(file);
      response.writeHead(200, { "Content-Type": type }).end(content);
    } catch (error) {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const id = await openNewProject(page, origin + "/index.html");
    await page.locator("#projectionTabBtn").click();
    await page.evaluate(() => {
      window.originalOpen = window.open;
      window.open = () => null;
    });
    await page.locator("#projectionPlayOverlayBtn").click();
    await expect(page.locator("#projectionConsoleNote")).toContainText("window was blocked");
    await page.evaluate(() => { window.open = window.originalOpen; });

    const snapshotKey = `projektik.projection.session.v1.${id}`;
    await setDeniedKey(page, snapshotKey);
    const popupEvent = page.waitForEvent("popup");
    await page.locator("#projectionPlayOverlayBtn").click();
    const popup = await popupEvent;
    await expect(page.locator("#projectionWindowState")).toHaveText("Disconnected");
    await expect(popup.locator("#projectionStatusText")).toHaveText("No console connected");
    await setDeniedKey(page, null);
    await page.getByRole("button", { name: "Reconnect projection window" }).click();
    await expect(popup.locator("#projectionStatusText")).toHaveText("Linked");
    await popup.evaluate(() => {
      const denyFullscreen = () => Promise.reject(new DOMException("Fullscreen denied by test", "NotAllowedError"));
      document.documentElement.requestFullscreen = denyFullscreen;
      document.exitFullscreen = denyFullscreen;
    });
    await page.locator("#projectionFullscreenBtn").click();
    await expect(page.locator("#projectionConsoleNote")).toContainText("Use F in projection window");
    await expect(popup.locator("#projectionStatusText")).toHaveText("Linked");

    const leaseKey = snapshotKey + ".connection";
    const firstLease = await page.evaluate((key) => localStorage.getItem(key), leaseKey);
    await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), leaseKey), { timeout: 8_000 }).not.toBe(firstLease);
    await expect(popup.locator("#projectionStatusText")).toHaveText("Linked");

    await page.goto(origin + "/index.html");
    await expect(popup.locator("#projectionStatusText")).toContainText("Disconnected");
    await expect(popup.locator("#projectionEmpty")).toBeHidden();
    await page.goto(`${origin}/editor.html?project=${id}`);
    await page.locator("#projectionTabBtn").click();
    await page.locator("#projectionPlayOverlayBtn").click();
    await expect(popup.locator("#projectionStatusText")).toHaveText("Linked");
    await popup.close();
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
