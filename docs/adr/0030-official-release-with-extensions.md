# ADR 0030: 公式の配布物は拡張を組み込んだリリースのビルドとして出し、拡張入りでも更新を確かめる

- ステータス: Accepted（PO の依頼。2026-11-28）
- 日付: 2026-11-28
- 関係: Amends [ADR 0008](./0008-mit-no-server-open-source.md) の追記 5（「拡張入り・開発時の配置のビルドは押しても確認しない」）。[ADR 0015](./0015-extension-points-and-separately-licensed-additions.md) の決定 2（公式の配布物には別ライセンスの拡張が入りうる）を実際に行う形。[docs/release.md](../release.md)

## Context

- これまでの公式の配布物（GitHub Releases の zip、tap の cask、アプリの中の更新）は本体だけで作っていた。`bun run release` は拡張を組み込まず、拡張が入っていれば止まった（`--from-app` と、使い直す一式の確かめも同じ）。
- 次の版から、公式の配布物は拡張を組み込んで出す（ADR 0015 の決定 2）。
- 更新確認は「拡張を組み込んだビルド」を手元の別のビルドとみなして確認しなかった（`updateBuildOff` の `custom_build`。公開の配布物は本体だけだったので、拡張入りのビルドを公開の版で置き換えないため）。このままだと、拡張入りの公式の配布物を入れた利用者は次の版を受け取れない。
- 拡張の動作が macOS の許可を求めることがある（利用者が入れたローカルネットワークのアドレスへの接続。ローカルネットワークの許可は、デーモンの責任のあるアプリの Turnlane.app に帰属する。Apple の TN3179）。許可の説明（`NS…UsageDescription`）は Turnlane.app の Info.plist に要るが、本体には拡張の中身を書かない（ADR 0015 の決定 4）。

## Decision

1. **リリースのビルドの印**: `bun run release` が作るビルドだけ、`scripts/build.ts` が `--define __TURNLANE_RELEASE__=true` を埋め込む（core の `RELEASE_BUILD`）。`bun run build`・`build:app` を手で動かしたビルドには付かない。
2. **更新確認**: `updateBuildOff` は「拡張を組み込み、かつリリースのビルドでない」ときだけ `custom_build`（確認しない）にする。リリースのビルドは拡張入りでも、拡張なしの公式の配布物と同じに確認・取得・置き換えをする（ADR 0008 の追記 4 の検証はそのまま。Team ID が同じでなければ入れない）。開発時の配置（`dev_install`）・設定 `update.check`・ループバックの差し替えの扱いは変えない。手で拡張を組み込んだビルド（拡張の開発、拡張の試しの接続先に向けたビルドなど）は今までどおり確認しない。
3. **リリースに拡張を渡す口**: `bun run release` は `--ext <dir>`（繰り返せる）を受け、`build:app` に渡す。アプリの Info.plist の `TurnlaneExtensions` が `--ext` の拡張とちょうど同じであることを、ビルドの直後・`--from-app`・使い直す一式（`--publish`）の確かめで見る。`--ext` が無ければ今までどおり拡張なしを求める。
4. **拡張の側の確かめの口**: `bun run release --check-app <script>` は、使う前のアプリ（ビルドの直後・`--from-app`・使い直す zip の中）に `bun <script> <Turnlane.app>` を動かし、0 以外で止める（dist/ と tap に何も書かない）。何を確かめるか（入ってはいけない物・入っているべき物）は拡張の側が持ち、本体は中身を知らない。スクリプトはアプリを読むだけにする。
5. **許可の説明**: 拡張の `extension.json` は `usage`（`NS…UsageDescription` のキーと文）を持てる。`build:app` はそれを Turnlane.app の Info.plist に入れ、`checkBundle` で入ったことを確かめる。本体が自分で入れる説明（カレンダー・オートメーション）は上書きできず、2 つの拡張が同じキーに違う文を書くことも断る。entitlements は足さない（拡張が使うキーチェーンは `/usr/bin/security` 経由、外への接続と待ち受けは App Sandbox の外なので entitlement が要らない）。

## Consequences

- 公式の配布物を出す手順は、拡張のリポジトリの側のスクリプトから本体の `bun run release` を `--ext`・`--check-app` 付きで呼ぶ形になる（拡張の名前は本体に書かない）。本体だけの `bun run release` は、フォーク・テスト用に今までどおり動く。
- 本体だけの版（0.8.x）の利用者は、いつもの自動更新で拡張入りの版に上がる（同じ Team ID・同じ GitHub Releases）。拡張の設定・テーブルは起動時に足され、ライセンスキーの無い利用者には拡張の機能は止まったまま、本体は今までどおり動く（ADR 0015 の決定 3。判定は拡張の中）。
- README の Privacy の「拡張入りのビルドは確認しない」は「リリース以外で拡張を組み込んだビルドは確認しない」になる。
- リリースのビルドの印はビルドのときの定数で、フォークでも付けられる。付けたフォークのビルドは更新確認をするが、置き換えは Team ID が同じ公式の配布物に限られる（ADR 0008 の追記 4）ので、別の開発者のビルドが公式の版で置き換わることは無い（検証に落ちて手動の案内になる）。
