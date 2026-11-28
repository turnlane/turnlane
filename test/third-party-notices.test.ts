/**
 * 第三者の部品の表記（THIRD_PARTY_NOTICES.md。scripts/third-party-notices.ts が依存から起こす）が今の依存と合っていること。
 * 設定の「このアプリについて」とアプリの中の Notices/ に同じ文が入るので、依存を変えたら生成し直す
 * （Rust の節は cargo が要るので、ここでは JavaScript の部品だけを見る）
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { thirdPartyCount } from "../packages/core/src/api/notices.ts";
import { collectJs, renderJsTable } from "../scripts/third-party-notices.ts";

const ROOT = join(import.meta.dir, "..");

describe("THIRD_PARTY_NOTICES.md", () => {
  test("JavaScript の部品の表が今の依存と同じ（違えば bun scripts/third-party-notices.ts）", () => {
    const md = readFileSync(join(ROOT, "THIRD_PARTY_NOTICES.md"), "utf8");
    const table = renderJsTable(collectJs()).join("\n");
    expect(md).toContain(`## JavaScript packages\n\n${table}\n\n## Rust crates`);
  });

  test("部品の件数は表の行（頭と区切りの行を除く）", () => {
    expect(thirdPartyCount(null)).toBe(0);
    expect(
      thirdPartyCount(
        [
          "# T",
          "",
          "| Package | Version |",
          "|---|---|",
          "| a | 1 |",
          "| b | 2 |",
          "",
          "| Crate | Version |",
          "|---|---|",
          "| c | 3 |",
        ].join("\n"),
      ),
    ).toBe(3);
    const md = readFileSync(join(ROOT, "THIRD_PARTY_NOTICES.md"), "utf8");
    expect(thirdPartyCount(md)).toBeGreaterThan(collectJs().length);
  });
});
