// 工作台「导出 → 原始文件 (zip)」旅程（真实服务 + 真实库 + 真实盘上原件）：
// 页头导出菜单点「原始文件 (zip)」→ 下载 context_session_*.zip → 7za 独立解包：
// 原文件逐字节与盘上原件一致、包根 export-manifest.json 记明会话与文件；bundle
// 形态下清单的成员与语料清单（夹具 workflow.json）对得上，全员成员都在包里，
// 且每个成员的载荷与清单所记的种类自洽（originals = 原件原样，db = 一个 .db.7z）。
// 语料：solo = claude-sample（源文件 tests/ut/data/e2e/claude-sample.jsonl）；
// bundle = minidemo01（三成员）。

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { expect, test, type Page } from "./fixtures";
import { BASE_URL, CLAUDE_SAMPLE_SESSION_ID, E2E_RUN_ID, MINI_BUNDLE_DIR, REPO_ROOT } from "./constants";
import { RunWorkbenchPO } from "./support/pom/RunWorkbenchPO";
import { stripFilePicker } from "./support/file-picker";
// e2e 没有 @/ 别名：7za 的路径只能取自这唯一出处——发布包里的 7za 不带执行位，
// 绕过它直接取 7zip-bin 的路径去拉进程，在全新安装的 CI 上必 EACCES
import { sevenZipBin } from "../../src/lib/seven-zip-bin.ts";

const SOLO_MAIN = `sessions/${CLAUDE_SAMPLE_SESSION_ID}/claude-sample.jsonl`;
const SOLO_FIXTURE = path.join(REPO_ROOT, "tests/ut/data/e2e/claude-sample.jsonl");

interface Manifest {
  format: string;
  run: { id: string; kind: string; name: string };
  sessions: Array<{ taskId: string; kind: "originals" | "db"; dir: string; files: Array<{ path: string; role: string }> }>;
}

/** minidemo01 的语料事实（直接读夹具，不经服务）：run 名取 workflow.json，
 *  成员 = sessions/ 下的会话（未被引用的 *_unref 不是 run 成员）。 */
const MINI_WORKFLOW = JSON.parse(fs.readFileSync(path.join(MINI_BUNDLE_DIR, "workflow.json"), "utf-8")) as { name: string };
const MINI_MEMBERS = fs.readdirSync(path.join(MINI_BUNDLE_DIR, "sessions"))
  .filter(d => d.endsWith(".native") && !d.includes("unref"))
  .map(d => d.slice(0, -".native".length))
  .sort();

/** 菜单打开后点「原始文件」条目并捕获下载（菜单已开，不再点触发钮） */
async function downloadArchive(page: Page, run: RunWorkbenchPO): Promise<{ file: string; suggested: string }> {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    run.exportMenuItem("archive").click(),
  ]);
  const suggested = download.suggestedFilename();
  const file = path.join(test.info().outputDir, suggested);
  await download.saveAs(file);
  return { file, suggested };
}

/** 7za 独立解包（不信任写入器自己的任何读回逻辑），返回包内文件相对路径（排序） */
function extract(file: string): { dir: string; entries: string[] } {
  const dir = path.join(test.info().outputDir, `unzipped-${Math.random().toString(36).slice(2, 8)}`);
  const r = spawnSync(sevenZipBin(), ["x", "-y", `-o${dir}`, file], { stdio: ["ignore", "pipe", "pipe"] });
  // 拉不起来时 status / stderr 都是空，原因只在 error 里
  expect(r.status, `7za extract failed: ${r.error?.message ?? r.stderr?.toString()}`).toBe(0);
  const entries: string[] = [];
  const walk = (at: string, rel: string) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const child = path.posix.join(rel, entry.name);
      if (entry.isDirectory()) walk(path.join(at, entry.name), child);
      else entries.push(child);
    }
  };
  walk(dir, "");
  return { dir, entries: entries.sort() };
}

test.describe("工作台导出原始文件 (zip)", () => {
  test("solo：点「原始文件 (zip)」→ 下载 zip → 原文件逐字节一致 + 根级清单", async ({ page }) => {
    await stripFilePicker(page);
    const run = new RunWorkbenchPO(page);
    await run.goto(`solo:${CLAUDE_SAMPLE_SESSION_ID}`);
    await run.openExportMenu();
    await expect(run.exportMenuItem("archive")).toHaveText("原始文件 (zip)");

    const { file, suggested } = await downloadArchive(page, run);
    expect(suggested).toBe(`context_session_${CLAUDE_SAMPLE_SESSION_ID}.zip`);
    const { dir, entries } = extract(file);
    expect(entries[0]).toBe("export-manifest.json");
    expect(entries).toContain(SOLO_MAIN);
    expect(fs.readFileSync(path.join(dir, ...SOLO_MAIN.split("/"))).equals(fs.readFileSync(SOLO_FIXTURE))).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "export-manifest.json"), "utf-8")) as Manifest;
    expect(manifest.format).toBe("session-archive");
    expect(manifest.run).toEqual({ id: `solo:${CLAUDE_SAMPLE_SESSION_ID}`, kind: "solo", name: CLAUDE_SAMPLE_SESSION_ID });
    expect(manifest.sessions).toHaveLength(1);
    expect(manifest.sessions[0]).toEqual(expect.objectContaining({
      taskId: CLAUDE_SAMPLE_SESSION_ID, kind: "originals", dir: `sessions/${CLAUDE_SAMPLE_SESSION_ID}`,
    }));
    expect(manifest.sessions[0].files.find(f => f.role === "main")?.path).toBe(SOLO_MAIN);
    // 包里该会话目录下的文件 = 清单所列文件，一个不多一个不少
    const listed = manifest.sessions[0].files.map(f => f.path).sort();
    expect(entries.filter(e => e.startsWith(`sessions/${CLAUDE_SAMPLE_SESSION_ID}/`))).toEqual(listed);
  });

  test("bundle：清单成员与语料清单一致、全员进包，每个成员的载荷与清单所记种类自洽", async ({ page }) => {
    expect(MINI_MEMBERS).toHaveLength(3);
    await stripFilePicker(page);
    const run = new RunWorkbenchPO(page);
    await run.goto(E2E_RUN_ID);
    await run.openExportMenu();

    const { file } = await downloadArchive(page, run);
    const { dir, entries } = extract(file);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "export-manifest.json"), "utf-8")) as Manifest;
    // run 身份：bundle 取语料清单里的 run 名
    expect(manifest.run).toEqual({ id: E2E_RUN_ID, kind: "bundle", name: MINI_WORKFLOW.name });
    // 清单里的会话 = 语料里的全员成员
    expect(manifest.sessions.map(s => s.taskId).sort()).toEqual(MINI_MEMBERS);
    // 清单所列文件全部在包里；载荷与种类自洽：originals 的文件不是导出 db，
    // db 载荷恰好一个导出件（.db.7z）
    for (const session of manifest.sessions) {
      expect(session.files.length).toBeGreaterThan(0);
      for (const f of session.files) expect(entries).toContain(f.path);
      const dbExports = session.files.filter(f => f.path.endsWith(".db.7z"));
      if (session.kind === "originals") expect(dbExports).toHaveLength(0);
      else expect(dbExports).toHaveLength(1);
    }
  });
});
