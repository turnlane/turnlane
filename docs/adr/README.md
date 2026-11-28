# Architecture Decision Records

English summaries: [README.en.md](README.en.md).

| # | タイトル | ステータス |
|---|---|---|
| [0001](./0001-local-daemon-spa-tauri.md) | ローカル常駐デーモン + React SPA、配布は Phase1 から Tauri 2 シェル | Accepted（Amended by 0010: Tauri シェルは Phase0 の常用中に入れ、デーモンのクライアントとして作る） |
| [0002](./0002-local-sqlite-source-of-truth-hlc-lww-sync-later.md) | ローカル SQLite を正とし、同期は HLC + LWW で後付けする | Accepted（Amended by 0008: 同期サーバーは作らない） |
| [0003](./0003-calendar-eventkit-phase0-google-api-phase1.md) | カレンダーは Phase0 で EventKit、Phase1 で Google Calendar API を追加 | Accepted（Amended by 0008: Google API 直結の部分は Superseded。EventKit のみ。Amended by 0010: ヘルパは Tauri へ移さず当面別のまま。2026-10-05 追記: 書き戻し先の既定は Calendar.app のデフォルトカレンダー、使い始めに過去のブロックを書かない。Amended by 0012: 時間ブロックの書き戻しをやめ、予定を dayline から作成・編集する） |
| [0004](./0004-ingestion-file-watch-primary-hooks-opt-in.md) | AI セッション取り込みはファイル監視を正とし、hooks は opt-in の速報層にする | Accepted |
| [0005](./0005-no-ai-session-body-storage-or-transmission.md) | AI セッションの会話本文は保存も送信もしない | Accepted（2026-10-03 追記: 日報の AI 要約はユーザー自身の Claude / Codex CLI で、日報の Markdown だけを渡す。Amended by 0018: 保存は限定した待ちの中身だけ許す） |
| [0006](./0006-bun-workspaces-toolchain.md) | ツールチェーンを Bun workspaces に揃える | Accepted（Amended by 0007） |
| [0007](./0007-bun-1-4-pin-and-build-conditions.md) | Bun を 1.4 系に固定し、単一バイナリのビルド条件を定める | Accepted（Amends 0006。Amended by 0009: hook の import 制限） |
| [0008](./0008-mit-no-server-open-source.md) | MIT ライセンスのオープンソースとして配布し、作者が運用するサーバーを持たない | Accepted（Amends 0002, 0003。更新確認の例外と LICENSE の確定を追記。追記 4: 同じ GitHub Releases からの取得・検証・置き換え。Amended by 0015: 拡張点と別ライセンスの拡張） |
| [0009](./0009-hook-allowlist-zero-dependency-module.md) | hooks の許可リストを collectors の依存ゼロのモジュールに置き、dl hook の import 制限を緩める | Accepted（Amends 0007） |
| [0010](./0010-desktop-shell-in-phase0-as-daemon-client.md) | デスクトップシェル（Tauri 2）を Phase0 の常用中に入れ、デーモンのクライアントとして作る | Accepted（Amends 0001, 0003。Amended by 0011 を提案中: 起動の登録とヘルパの同梱） |
| [0011](./0011-single-app-bundle-smappservice.md) | 配布物を Dayline.app 1つにまとめ、常駐プロセスを SMAppService で登録する | Proposed（Amends 0001, 0003, 0010。Amended by 0016: 名前） |
| [0012](./0012-events-in-calendar-tasks-stay-local.md) | タスクと予定を分ける。予定は dayline から Calendar.app へ書き、タスクの時間ブロックはカレンダーへ書かない | Accepted（Amends 0003。D-093。Amended by 0016: 予定の目印の URL） |
| [0013](./0013-presence-from-input-idle-only.md) | 在席は「最後の入力からの経過」だけで記録し、放置は在席の間だけ数える | Accepted（D-105・D-106・D-110。勤務時間を置き換える。2026-10-09 追記: 在席は入力のあった区間で保存する。D-139） |
| [0014](./0014-ai-launch-via-launch-id.md) | タスクから AI に頼むときは、端末に起動 ID だけを渡し、worktree は dayline が作ったものだけを片付ける | Accepted（D-107・D-109・D-110） |
| [0015](./0015-extension-points-and-separately-licensed-additions.md) | 本体に拡張点を持たせ、公式の配布物には別ライセンスの追加（拡張）を組み込めるようにする | Accepted（Amends 0008。D-108・D-110。Amended by 0017: 版の上げ方。Amended by 0024: 記録を範囲で読む・次の指示と答えの部品） |
| [0016](./0016-rename-to-turnlane.md) | 名前を Turnlane に変え、旧名（dayline）の導入を self-install で移す | Accepted（Amends 0011, 0012。D-089・D-091・D-124・D-127。移行のコードは公開前に外した: D-203） |
| [0017](./0017-extension-api-version-rule.md) | 拡張点の版（EXT_API_VERSION）は、足すときは上げず、変える・消すときに上げる | Accepted（Amends 0015） |
| [0018](./0018-bounded-local-storage-of-wait-details.md) | 会話の文は Mac の外に出さない。手元には限定した待ちの中身（指示の 1 行目・問い・許可のコマンド・エラーの種類）だけを保存する | Accepted（Amends 0005。D-218。Amended by 0027: 利用者がペアリングした端末にだけ、暗号化して送ってよい） |
| [0019](./0019-answer-from-turnlane.md) | Turnlane から答える: 答えは端末のタブに文字として届ける。自動では送らない（問いの全文は表示の瞬間に読み、答えは保存しない） | Accepted（D-238。Amended by 0023: 許可と選択肢の問いは hook で返す。Amended by 0026: 広げた画面は前のやり取りも読む） |
| [0020](./0020-asked-back-and-back-to-turn.md) | 問い返しは閉じずに待つ（保存した指示の 1 行目で判定。パーサの版は上げない）。閉じた行は手で自分の番に戻せる | Accepted（Issue #3） |
| [0021](./0021-report-from-own-scripts-and-agents.md) | 自分のスクリプト・エージェントの報告を、もう 1 つの取り込み元（spool と report アダプタ）として扱う。口は CLI・MCP・HTTP の 3 つで型は 1 つ | Accepted（Amended by 0022: ask_user に限り答えを AI に戻す） |
| [0022](./0022-ask-user-with-figures.md) | 図つきの問い（MCP の ask_user）: 答えをツールの結果で AI に戻す。問い・図・答えはデーモンのメモリにだけ持ち、図は sandbox と CSP の枠で描く | Accepted（Amends 0021。Amended by 0025: 拡張も読んで答えられる） |
| [0023](./0023-answer-through-the-permission-hook.md) | hook で答える: Claude Code の許可と選択肢の問いは PermissionRequest の hook で返す（端末に打てない Agent SDK のアプリにも届く。待ちと答えはデーモンのメモリだけ） | Accepted（D-364。Amends 0019） |
| [0024](./0024-extension-reads-session-record-and-sends-through-answer.md) | 拡張はセッションの記録を範囲で読める（呼ばれるたびに読み、保存しない）。次の指示と答えは本体と同じ確かめを通し、本体は自分から送らない | Accepted（Amends 0015。版は上げない: 0017。Amended by 0026: 広げた画面も同じ関数で読む。決定 6 の改めは 0027） |
| [0025](./0025-extension-reads-and-answers-ask-user.md) | 拡張は開いている図つきの問いを読み、画面と同じ関数で答え・閉じられる（中身は今までどおりデーモンのメモリにだけ。本体も拡張も保存しない。待ちは `askUser` で問いを示す） | Accepted（Amends 0022・0015。版は上げない: 0017。決定 5 の改めは 0027） |
| [0026](./0026-expanded-detail-reads-the-conversation-back.md) | 広げた画面は会話をさかのぼって読める（画面が求めたときに、拡張の部品と同じ関数で記録を範囲で読む。保存しない・ログに出さない） | Accepted（Amends 0024 の決定 5・0019 の Decision 10） |
| [0027](./0027-send-conversation-only-to-paired-devices.md) | 会話の文を、利用者がペアリングした端末にだけ送る（拡張の口は既定オフ。オンにする・端末を足す・外すは Mac の画面で。中身は端末ごとの鍵で暗号化し、経路は利用者が用意し、作者は中継もサーバーも動かさない。端末も口も中身を保存せず、ログにも出さない。LLM・作者・中継・テレメトリに送らないことは変えない） | Accepted（Amends 0018 の決定 1） |
| [0028](./0028-shown-state-off-turn.md) | 自分の番に無い「自分の番」「入力待ち」は、画面に出す状態をデーモンの 1 か所（`offTurn`）で決め、人が対応を済ませたものは「対応済み」と完了の色で出す（状態の列・集計は変えない。拡張も同じ値を読む。追記: CLI・MCP・頼んだタスクの AI の札も同じ値を読み、MCP は完了の側の状態と理由で返す。追記 2: 利用上限で止まったものも CLI・MCP が画面と同じ判定で `rate_limit` を返す） | Accepted（版は上げない: 0017） |
| [0029](./0029-attach-images-to-an-instruction.md) | 次の指示に画像を添える（Mac の画面が落とした・貼った画像をデーモンが一時の場所に書き、パスを文字として入力欄に入れる。中身で png / jpeg / gif / webp を確かめ 10MB まで。24 時間で消す。画面のクッキーだけが呼べる。配達の経路は変えない） | Accepted |
| [0030](./0030-official-release-with-extensions.md) | 公式の配布物は拡張を組み込んだリリースのビルドとして出し、拡張入りでも更新を確かめる（`bun run release --ext` と拡張の側の確かめ `--check-app`、リリースのビルドの印、拡張の許可の説明を Info.plist に） | Accepted（Amends 0008 の追記 5） |
| [0031](./0031-no-build-paths-in-the-app.md) | 配布物にビルドした人のホームのパスを入れない（シェルは `--remap-path-prefix`、カレンダーヘルパはデバッグの記号を入れない。リリースはどのファイルにもホームとリポジトリの場所が無いことを確かめて止める） | Accepted |
| [0032](./0032-free-time-text-from-the-daemon.md) | 期間の空きの文（「いつ空いていますか」に貼る文）はデーモンが作り、画面・CLI・MCP・拡張は同じ文を受け取る。決まりはデイビューの空き枠と同じ 1 つ。文と応答に時刻のほか（予定の題・場所・カレンダー名）を入れない。期間は 31 日まで | Accepted（版は上げない: 0017） |
| [0033](./0033-paired-devices-add-tasks-and-events.md) | ペアリングした端末から、タスク（題名と日付）・時間ブロック（Turnlane の中だけ）・予定（画面の予定の作成と同じ道でヘルパが書く）を足せる。直後の取り消しはその端末が足したものだけ。書き先のカレンダーは ID・名前・色だけを渡す。拡張点 `calendar.eventTargets`・`createEvent`・`deleteEvent` | Accepted（Amends 0027） |

形式: Context / Decision / Consequences。決定を変えるときは既存の ADR を書き換えず、新しい ADR を追加して旧 ADR のステータスを `Superseded by NNNN` にする。決定の一部だけを補正する場合は、新しい ADR に `Amends NNNN`、旧 ADR に `Amended by NNNN` と書いて相互にリンクし、旧 ADR の残りの決定は有効のままとする。
