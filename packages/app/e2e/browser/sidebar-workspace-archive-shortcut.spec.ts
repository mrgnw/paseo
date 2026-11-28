import { test, expect, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { selectSidebarStatusGrouping } from "../support/helpers/sidebar";
import {
  archiveFromRowButton,
  createGatedTeardown,
  pressArchiveShortcut,
  workspaceRow,
} from "../support/helpers/workspace-archive-undo";

// The archive shortcut used to be registered by the sidebar row itself, so it did nothing whenever
// the row was unmounted — a collapsed project section being the common case. It now lives in a
// single always-mounted handler keyed on the active route selection, like the pin shortcut.
// Returns the workspace route, so the test can assert archiving redirected off it.
async function openWorkspace(page: Page, workspaceId: string): Promise<string> {
  const row = workspaceRow(page, workspaceId);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(page).toHaveURL((url) => url.pathname.endsWith(`/workspace/${workspaceId}`), {
    timeout: 30_000,
  });
  return page.url();
}

function projectHeader(page: Page, project: SeededWorkspace) {
  return page
    .locator('[data-testid^="sidebar-project-row-"]')
    .filter({ hasText: project.projectDisplayName });
}

async function backgroundColor(locator: ReturnType<Page["locator"]>): Promise<string> {
  await locator.page().mouse.move(1, 1);
  return locator.evaluate((element) => getComputedStyle(element).backgroundColor);
}

async function collapseProjectSection(page: Page, project: SeededWorkspace): Promise<void> {
  const header = projectHeader(page, project);
  await expect(header).toHaveCount(1, { timeout: 30_000 });

  await header.click();
  await expect(workspaceRow(page, project.workspaceId)).toHaveCount(0, { timeout: 10_000 });
}

async function collapseStatusGroupContaining(page: Page, workspaceId: string): Promise<void> {
  const rows = page
    .locator('[data-testid^="sidebar-status-group-rows-"]')
    .filter({ has: workspaceRow(page, workspaceId) });
  await expect(rows).toHaveCount(1, { timeout: 30_000 });

  const rowsTestId = await rows.getAttribute("data-testid");
  const bucket = rowsTestId?.replace("sidebar-status-group-rows-", "");
  expect(bucket).toBeTruthy();

  await page.getByTestId(`sidebar-status-group-${bucket}`).click();
  await expect(workspaceRow(page, workspaceId)).toHaveCount(0, { timeout: 10_000 });
}

async function expectArchived(page: Page, workspace: SeededWorkspace, workspaceUrl: string) {
  await expect(page).not.toHaveURL(workspaceUrl);
  await expect
    .poll(async () => {
      const { entries } = await workspace.client.fetchWorkspaces();
      return entries.some((entry) => entry.id === workspace.workspaceId);
    })
    .toBe(false);
}

test.describe("Archive workspace shortcut", () => {
  test("archives the active workspace while its row is rendered", async ({ page }) => {
    const workspace = await seedWorkspace({ repoPrefix: "archive-shortcut-expanded-" });

    try {
      await gotoAppShell(page);
      const workspaceUrl = await openWorkspace(page, workspace.workspaceId);

      await pressArchiveShortcut(page);

      await expectArchived(page, workspace, workspaceUrl);
    } finally {
      await workspace.cleanup();
    }
  });

  test("archives the active workspace while its project section is collapsed", async ({ page }) => {
    const workspace = await seedWorkspace({ repoPrefix: "archive-shortcut-collapsed-" });

    try {
      await gotoAppShell(page);
      const workspaceUrl = await openWorkspace(page, workspace.workspaceId);
      await collapseProjectSection(page, workspace);

      await pressArchiveShortcut(page);

      await expectArchived(page, workspace, workspaceUrl);
    } finally {
      await workspace.cleanup();
    }
  });

  test("marks the collapsed project that holds the active workspace", async ({ page }) => {
    const active = await seedWorkspace({ repoPrefix: "archive-shortcut-marked-" });
    const other = await seedWorkspace({ repoPrefix: "archive-shortcut-unmarked-" });

    try {
      await gotoAppShell(page);
      const workspaceUrl = await openWorkspace(page, active.workspaceId);
      const activeRowColor = await backgroundColor(workspaceRow(page, active.workspaceId));
      await expect(workspaceRow(page, active.workspaceId)).toHaveAttribute("aria-selected", "true");
      expect(await backgroundColor(projectHeader(page, active))).not.toBe(activeRowColor);

      await collapseProjectSection(page, active);
      await collapseProjectSection(page, other);

      expect(await backgroundColor(projectHeader(page, active))).toBe(activeRowColor);
      expect(await backgroundColor(projectHeader(page, other))).not.toBe(activeRowColor);
      await expect(projectHeader(page, active)).not.toHaveAttribute("aria-selected", /.*/);
      await expect(projectHeader(page, active)).toHaveAccessibleName(
        `${active.projectDisplayName}, contains the current workspace`,
      );
      await expect(projectHeader(page, other)).not.toHaveAccessibleName(/current workspace/);

      await projectHeader(page, active).click();
      await expect(workspaceRow(page, active.workspaceId)).toHaveAttribute("aria-selected", "true");
      expect(await backgroundColor(projectHeader(page, active))).not.toBe(activeRowColor);
      await expect(projectHeader(page, active)).not.toHaveAccessibleName(/current workspace/);

      await archiveFromRowButton(page, active.workspaceId);
      await expectArchived(page, active, workspaceUrl);
    } finally {
      await active.cleanup();
      await other.cleanup();
    }
  });

  test("archives the active workspace while its status group is collapsed", async ({ page }) => {
    const workspace = await seedWorkspace({ repoPrefix: "archive-shortcut-status-" });

    try {
      await gotoAppShell(page);
      const workspaceUrl = await openWorkspace(page, workspace.workspaceId);
      await selectSidebarStatusGrouping(page);
      await expect(page.getByTestId("sidebar-status-list-scroll")).toBeVisible({
        timeout: 10_000,
      });
      await collapseStatusGroupContaining(page, workspace.workspaceId);

      await pressArchiveShortcut(page);

      await expectArchived(page, workspace, workspaceUrl);
    } finally {
      await workspace.cleanup();
    }
  });

  test("archives a different workspace while the first worktree is still tearing down", async ({
    page,
  }) => {
    const teardown = createGatedTeardown();
    const project = await seedWorkspace({
      repoPrefix: "archive-shortcut-teardown-",
      repo: { paseoConfig: teardown.paseoConfig },
    });
    const next = await seedWorkspace({ repoPrefix: "archive-shortcut-next-" });

    try {
      const { workspace: worktree, error } = await project.client.createWorkspace({
        source: {
          kind: "worktree",
          cwd: project.repoPath,
          worktreeSlug: "archive-shortcut-teardown",
        },
      });
      if (!worktree) throw new Error(error ?? "Could not seed the worktree");
      await gotoAppShell(page);

      await test.step("start the first archive and wait for its teardown", async () => {
        await openWorkspace(page, worktree.id);
        await pressArchiveShortcut(page);
        await teardown.expectStarted();
      });

      await test.step("archive the second workspace before the first archive finishes", async () => {
        const workspaceUrl = await openWorkspace(page, next.workspaceId);
        await pressArchiveShortcut(page);
        await expectArchived(page, next, workspaceUrl);
      });
    } finally {
      teardown.release();
      await project.cleanup();
      await next.cleanup();
    }
  });
});
