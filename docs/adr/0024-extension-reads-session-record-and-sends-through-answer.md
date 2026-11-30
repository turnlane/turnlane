# ADR 0024: 拡張はセッションの記録を範囲で読める（保存しない）。次の指示と答えは本体と同じ確かめを通す

- ステータス: Accepted（PO の依頼。2026-11-25）。Amended by [ADR 0026](./0026-expanded-detail-reads-the-conversation-back.md)（決定 5 のうち「本体の画面・HTTP の API の動きは変えない」を改め、広げた画面が同じ関数で記録を範囲で読む口 `GET /api/work-items/:id/transcript` を足す。本体が自分から読まない・送らないことは変えない）。決定 6 が求めていた ADR 0018 の決定 1 と README の Privacy の改めは [ADR 0027](./0027-send-conversation-only-to-paired-devices.md) で行った（利用者がペアリングした端末にだけ、暗号化して送ってよい）
- 日付: 2026-11-25
- 関係: Amends [ADR 0015](./0015-extension-points-and-separately-licensed-additions.md)（決定 1 の部品の一覧に足す）。[ADR 0017](./0017-extension-api-version-rule.md) の決定 1 に当たるので `EXT_API_VERSION` は上げない。[ADR 0018](./0018-bounded-local-storage-of-wait-details.md)・[ADR 0019](./0019-answer-from-turnlane.md)（Decision 4・10・11）・[ADR 0023](./0023-answer-through-the-permission-hook.md) の規則をそのまま使う

## Context

- 拡張（ADR 0015）は本体の内部を import できない（型だけ）。本体の部品は `ExtDeps` で渡す。今の `ExtDeps.ai` は AI の 1 回の実行（`runOneShot`）だけで、AI の作業の記録を読む口も、次の指示・答えを送る口も無い。
- 本体には、表示の瞬間に記録を読む口（最後の返答 `GET /api/work-items/:id/last-reply`、待ちの中身 `GET .../wait`）と、送る口（`POST .../instruct`・`POST .../answer`）がある。どれも利用者の操作を受けて呼ばれ、読んだ文を保存しない。送る前の確かめ（終わったセッションに打たない、待ちが閉じていれば送らない、確かめが落ちたら端末を探さない）は `Answerer` の中にある。
- 最後の返答は記録の末尾の 1 まとまりだけで、それより前の指示・返答の流れは読めない。
- 拡張がこれらを使いたいとき、拡張の中に同じ判定を書き写すと、本体の規則が変わったときにずれる。迂回の口になる。

## Decision

1. **記録を範囲で読む部品を足す**: `ExtDeps.ai.transcript(workItemId, { before?, after?, limit? })`。
   - 読むセッションは最後の返答と同じ（AI 項目の最後のターンのセッション。`sessionOf`）。カーソルにはセッションが入っていて、同じ AI 項目のセッションならそれを読み続ける。
   - 返すのは人の指示と AI の文の項目を古い順に。各項目に位置（カーソル。中身の形に頼らない文字列）・役割（`user` / `assistant`）・文・時刻・使ったツールの名前の一覧（40 個まで。数は `toolCount`）。thinking・ツールの引数と結果は返さない。`limit` は 1〜50（既定 20）。`before` も `after` も無ければ末尾から。続きの印は `hasBefore`・`hasAfter`。
   - 人の指示の見分けはパーサのターンの始まりと同じ: `origin.kind` が human で isMeta でない user レコードと、Agent SDK の上のアプリの入力（origin が無く `promptSource` が sdk、本文が文字列か `text` のブロックの配列。entrypoint が `sdk-*` のものは除く。規則は `prompt-origin.ts`）。task-notification・自動圧縮の要約（`isCompactSummary`）・メタ・中断の印・ツールの結果は指示にしない。サブエージェント（`isSidechain`）は見ない。
   - AI の項目のまとめ方: 文の後に続くツールだけの呼び出しは同じ項目にまとめ、ツールの後に文が来たら新しい項目にする（文だけが続くときは最後の返答と同じく改行 2 つでつなぐ）。人の指示・task-notification・中断の印で区切る。
   - 状態は最後の返答と同じ言葉に、`unsupported`（範囲で読めない取り込み元）と `bad_cursor`（位置がこの AI 項目の記録の行の始まりでない）を足す。設定「行に中身を出す」（`turn.show_detail`）がオフなら記録を読まない（`off`）。
   - 伏せ字は最後の返答と同じ規則（ADR 0005 の 2026-10-16 の追記）を、切る前に通す。
   - **1 項目の文の上限は 8,000 字**（最後の返答は 2,000 字）: 範囲で読むのは指示と返答の流れを追うためで、長い返答の途中で切れると追えない。送れる指示の上限（4,000 字）の倍にし、自分の送った指示は切らずに読めるようにする。1 回の応答は 50 項目 × 8,000 字が上限になる。
   - 対象は Claude Code。Codex は `unsupported`（rollout の人の入力の文の形をまだ確かめていない。最後の返答の読み方では足りない）。報告のセッション（ADR 0021）も `unsupported`。
2. **読むだけで、何も保存しない**: 呼ばれるたびに記録のファイルを読み、項目を返して捨てる（索引・写し・キャッシュを持たない）。読んだ文は本体の DB・ログ・SSE・MCP・通知・エクスポートに入れない（読む関数はロガーを受け取らない）。位置は記録の行のバイト位置なので、本体は何も覚えずに続きを読める。1 回に読むのは 32 MB まで（超えたら続きありとして返す）、1 行 4 MB を超える行（画像・大きなツールの結果）は読まない。
3. **次の指示と答えは、HTTP と同じ関数を通す**: `ExtDeps.ai.instructCheck`・`instruct`・`wait`・`answer`。中身は `Answerer` の `instructCheck`・`instruct`・`wait`・`answer`（HTTP のハンドラが呼ぶものと同じ）で、入力の検証も HTTP と同じ zod の形（`apps/daemon/src/answer/input.ts`）。送る前の確かめ（設定・プロセス・待ち・ターンの終わり、待ちが開いているか、確かめが落ちたら端末を探さない・ps も tmux も起動しない）は `Answerer` の中にあり、拡張から迂回する口は無い。結果は `ExtResult`（`{ ok: true, value }` か、HTTP と同じ状態コードと言葉の `{ ok: false, status, error }`）。
4. **1 日のビューを読む部品を足す**: `ExtDeps.day.today()`（今日の論理日。`/api/inbox` の today と同じ）と `ExtDeps.day.get(date)`（`GET /api/day/:date` の day と同じ）。今ある部品（`calendar.events` は題名を渡さない、`tasks.get` は 1 件ずつ）の組み合わせでは同じものを作れないので足す。予定の題名を含む。
5. **本体は自分から何も送らない**: これらの部品を本体は自分から呼ばない。送るのは拡張が明示的に呼んだときだけで、本体の画面・HTTP の API の動きは変えない。本体はどこにも接続しない（ADR 0008・ADR 0015 の決定 3 のまま）。
6. **ADR 0018 の決定 1 は変えない**: この ADR は、拡張が手元で記録を読み、送る口を足すだけ。拡張が読んだ文を Mac の外へ渡すことは、この ADR では決めていない。そうする拡張を組み込むなら、その前に ADR 0018 の決定 1 と README の Privacy の節を改める（新しい ADR）。

## Consequences

- 拡張は本体の内部を import せずに、AI の作業の指示と返答の流れを読み、次の指示と答えを本体と同じ規則で送れる。規則を変えるときは本体の 1 か所を変えればよい。
- 範囲で読むのは要求のたびのファイルの読み取りなので、記録が消えれば（Claude Code は既定 30 日）読めない（`gone`）。保存しないことと引き換え。
- 動作中のセッションの末尾の項目は、後で文やツールが増えうる（`after` に最後の位置を渡しても、その項目自身は返らない）。新しい内容を取り直すときは、1 つ前の位置を `after` に渡すか、位置なしで末尾を読む。
- 番兵のテスト（`test/privacy.test.ts`）は、テスト用の拡張のルートから範囲で読み、読んだ文が DB・ログ・SSE・MCP・エクスポートに出ないことも確かめる。
- 型は拡張点の公開の API になる。足しただけなので `EXT_API_VERSION` は 2 のまま（ADR 0017 の決定 1）。中身は [m2-api.md](../spec/m2-api.md) 28 章。
