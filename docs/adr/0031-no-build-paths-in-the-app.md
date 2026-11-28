# ADR 0031: 配布物にビルドした人のホームのパスを入れない

- ステータス: Accepted（PO の依頼。2026-11-28）
- 日付: 2026-11-28
- 関係: [ADR 0008](./0008-mit-no-server-open-source.md)（個人の環境固有の情報を残さない）、[ADR 0030](./0030-official-release-with-extensions.md)、[docs/release.md](../release.md)

## Context

- これまでの Turnlane.app には、ビルドした Mac のホームのパス（ユーザー名を含む）が入っていた。測ったところ、入っていたのは 2 つだけ。
  - デスクトップのシェル（Rust）: panic の場所の文字列に、依存の crate（cargo のレジストリ）と標準ライブラリ（rust-src のある sysroot）の絶対パスが数百件。
  - カレンダーヘルパ（Swift）: リンカが残すデバッグの記号（オブジェクトとソースの絶対パス）が十数件。
  - `turnlaned`・`turnlane`（bun の単一バイナリ。モジュールは `/$bunfs/root/…`）、Web の資産、Info.plist、LaunchAgent の plist、署名の情報には入っていなかった（拡張を組み込んだビルドも同じ）。
- cargo の `trim-paths` は使っている Rust（1.92）ではまだ不安定。

## Decision

1. **シェル**: `apps/desktop/scripts/build.sh` が `CARGO_ENCODED_RUSTFLAGS` に `--remap-path-prefix` を入れる（ホーム → `~`、cargo のホーム → `/cargo`、sysroot → `/rustc-sysroot`、リポジトリ → `/turnlane`。後に書いたものが勝つので広い順）。値は実行時に `scripts/build-paths.ts rustflags` が決める。動作は変わらない（panic の文のファイル名と、配らない dSYM の行の表のパスが変わるだけ）。
2. **カレンダーヘルパ**: `swift build` に `-Xlinker -S`（デバッグの記号を入れない）と `-Xswiftc -file-prefix-map <ヘルパの場所>=.`（`#filePath` などを相対に）を付ける。
3. **守り**: リリースのビルド（`buildApp` の `release`）・`--from-app`・使い直す一式の zip の中のアプリで、どのファイル（symlink はたどらない）にもビルドした人のホーム（`os.homedir()`・`$HOME`・その実体）とリポジトリの場所が無いことを確かめ、あればリリースを止める（`build path in <ファイル>: the home folder (<件数>)`。パスの実物は出さない）。探す文字列は実行時に決め、リポジトリに書かない。リリースでない `build:app` は警告だけにする。手で確かめるときは `bun scripts/build-paths.ts check <Turnlane.app>`。

## Consequences

- 既に出した版のアプリには、作者の Mac のホームのパスが残ったまま（差し替えない。次の版から消える）。
- Rust の rustflags を変えたので、最初のリリースのビルドはシェルの依存を全部作り直す。
- 新しい依存やツールが別の場所（たとえば mise の入れた toolchain）の絶対パスを入れても、ホームの中なら守りで止まる。ホームの外のパス（`/opt/…` など）は見ない。
