# ADR 0028: 自分の番に無い「自分の番」「入力待ち」は、画面に出す状態をデーモンの 1 か所で決め、人が対応を済ませたものは「対応済み」と出す

- ステータス: Accepted（PO の依頼。2026-11-27）
- 日付: 2026-11-27
- 関係: [ADR 0015](./0015-extension-points-and-separately-licensed-additions.md) の部品の一覧に足す。[ADR 0017](./0017-extension-api-version-rule.md) の決定 1 に当たるので `EXT_API_VERSION` は上げない。作業項目の状態の判定（phase0-plan 3.3、`packages/core/src/derive/status.ts`）は変えない

## Context

- 作業項目の状態（`work_item.status`）は、人が対応を済ませた（自分の番を完了・対応不要にした、期限が切れた、別の待ちに置き換わった）後も、AI が次に動くまで `your_turn`・`needs_input` のまま残る。自分の番の一覧（`queue()`。`GET /api/queue` の `items`）は、開いている YOUR TURN のタスクがある項目だけ。
- 画面のうち、AI の項目の状態を出す所（今日の AI のレーンの線と印、デイビューのレーン、詳細パネルと広げた画面の見出し、ホバーの吹き出し、AI の画面の行、⌘K の検索）は作業項目の状態をそのまま出していた。そのため、自分の番の一覧・件数・メニューバーには無いのに、レーンや見出しでは「自分の番」「入力待ち」の色と言葉になり、食い違っていた。
- 画面ごとに `queue()` と突き合わせると、規則が画面の数だけでき、ずれる。拡張も同じ食い違いを自分で直していた（規則の書き写し）。

## Decision

1. **判定はデーモンの 1 か所**: `apps/daemon/src/derive/off-turn.ts` の `offTurnMap` が、`your_turn`・`needs_input` で自分の番に無い作業項目（隠した項目は除く）ごとに、その訳 `offTurn` を決める。規則そのものは core の純粋関数 `offTurnOf`（`packages/core/src/off-turn.ts`）:
   - 自分の番（`queue()`。スヌーズ中・時間に置いた・問い返し中の行を含む）に有る、または図つきの問いが開いている（返した後、AI が受け取るまでを含む）: 付けない（今までどおり）
   - 猶予中の問い（`GET /api/queue` の `grace`。D-245）に有る: `grace`
   - `your_turn` で理由が `pr_open`・`edits`・`hook:stop`（画面が「AI 完了」と出すもの）: `ai_done`
   - ほかで、今の待ちに当たる自分の番のタスク（YOUR TURN のタスク）が作られ、閉じられている（済み・対応不要・期限切れ・置き換え）: `handled`（人が対応を済ませた）。今の待ちは、作業項目が今の状態になった時刻（`status_changed_at`）以後に作られたタスクで見分ける（前の待ちの閉じたタスクだけなら当たらない）
   - 今の待ちのタスクが 1 つも作られていない（返答タスクを作らない設定、プログラム経由のセッションの許可待ちなど。理由を問わない）: 付けない（状態のまま、自分の番・入力待ちの色と言葉）
2. **項目に付けて渡す。状態の値は変えない**: `offTurn` は `AiItemSummary`（`LiveItem`・`SearchAiItem` も）の任意のフィールドで、ボード（`GET /api/board`）・デイビュー（`GET /api/day/:date`）・詳細（`GET /api/work-items/:id`）・AI の画面（`GET /api/ai/live`）・検索（`GET /api/search`）の応答に付く。`status`・`reason` は作業項目の値のまま。作業項目の状態の列、待ち時間・日報・書き出しの集計、MCP と CLI が読む `GET /api/work-items` と `GET /api/queue` は変えない。
3. **画面は受け取った値を出すだけ**: 画面は表示の入口（レーンのブロック、詳細の見出し、ホバー、AI の画面の行、検索の印）で core の `shownItem` を通し、`offTurn` が `handled` の項目を完了（`status: done`・`reason: handled`）として描く。色は完了と同じ薄い色、言葉は「対応済み」（`Handled`）。`grace` と `ai_done` は今までどおり（猶予中は自分の番の印と `猶予 3m`、AI 完了は「AI 完了 · PR の確認待ち」など）。操作（答える・完了・対応不要など）の判定には `shownItem` を使わない。画面は自分で `queue()` と突き合わせない。
4. **拡張も同じ値を読む**: 拡張の `day.get(date)` は `GET /api/day/:date` の `day` と同じなので、AI の作業の帯の項目に同じ `offTurn` が付く。拡張は自分で規則を持たず、これを読む。あわせて `ExtDeps.graceQueue()`（`GET /api/queue` の `grace` と同じ猶予中の問いの行）を足す。どちらも足しただけなので `EXT_API_VERSION` は 2 のまま。`offTurn` の値の集まり（`grace` / `ai_done` / `handled`）は、増やすときは版を上げる（ADR 0017 の決定 2 の「戻り値の型を広げる」に当たる）。

## Consequences

- 自分の番の一覧・件数・メニューバー（`queue()`）と、レーン・見出し・ホバーの「自分の番」「入力待ち」が同じになる。規則を変えるときは `offTurnOf` の 1 か所を変える。
- 応答を組み立てるたびに、`your_turn`・`needs_input` の項目があれば自分の番の項目の ID と猶予中の問いを読む（`queue()` の行は組み立てない）。
- 自分の番のタスクを作らない設定（`followup.kinds` のオフ）や、プログラム経由のセッション（許可待ちのタスクを作らない）の `your_turn`・`needs_input` は、自分の番の一覧には出ないが、人が対応したわけではないので「対応済み」にせず、状態のまま出す（一覧と画面の色は食い違うまま。2026-11-27 の PO の決定）。
- 状態が変わらないまま次の待ちに移った（同じ状態のまま、前の待ちのタスクを閉じた後に新しい待ちが始まり、そのタスクがまだ無い）形は、今の状態になった時刻では見分けられない。前の待ちのタスクが今の状態になった後に作られていれば `handled` になりうる。
- `GET /api/work-items`（`turnlane ai`・MCP の `get_ai_work` が読む）と頼んだタスクの AI の状態（`TaskAiView.state`）は今までどおり作業項目の状態を使う。
- 日報の「AI がやったこと」の状態の言葉（design README の R66）は、この ADR より前からの別の判定のまま。

## 追記（2026-11-27）: CLI・MCP・頼んだタスクの AI の札も同じ offTurn を読む

PO の決定。決定 2 と Consequences の「`GET /api/work-items`（`turnlane ai`・MCP の `get_ai_work` が読む）と頼んだタスクの AI の状態（`TaskAiView.state`）は今までどおり」を次のように改める。判定は決定 1 の `offTurnOf` のまま（規則は足さない）。

1. **値を足して渡す（状態の値は変えない）**: `GET /api/work-items` の項目（`AiItem`）と、頼んだタスクの AI（`TaskAiView`）に任意のフィールド `offTurn` を足す（値は決定 1 と同じ）。`status`・`reason`・`state` は今までの値のまま。`GET /api/work-items` の並びは画面に出す状態（`handled` は完了）で決める。頼んだタスクの AI はタスクの一覧の多くの応答から組み立てるので、AI の仕組みが DB ごとに `offTurnMap` の作り方を置き（`provideOffTurn`）、`aiByTask` がそれを読む。
2. **MCP の `get_ai_work`**: 値を読むのは AI（秘書など）で、「自分の番が n 件」と人に伝える元になる。`offTurn` の付いた項目は、今ある値だけで「自分の番」「入力待ち」と読めない形にする: `status: "done"` と `reason`（`handled` = 人が対応を済ませた / `grace` = 猶予中の問い / AI 完了は作業項目の理由のまま `pr_open`・`edits`・`hook:stop`）。`reason` はこのときだけ付ける（ほかの項目は今までの形）。写し方は core の `offTurnState` の 1 か所。件数は今までどおり `get_today`・`get_day` の `your_turn`（`queue()` の開いている行。`list_your_turn` の件数と同じ）で、ツールの説明文にもそう書く。
3. **CLI の `turnlane ai`**: 札は画面と同じ言葉で、`handled` は `対応済み`（`Handled`）、`ai_done` は `AI 完了`（`AI done`）、`grace` とタスクの無い待ちは状態のまま。並びは 1 のとおり。`--json` は MCP と同じく `offTurnState` で `status`・`reason` を写す（`offTurn` は残す）。
4. **頼んだタスクの AI の札**: `offTurn` が `handled` なら、画面のほかの所と同じく完了の印・薄い色で `対応済み`。主ボタンなどの操作の判定は今までどおり `state` を見る。
5. 作業項目の状態の列、待ち時間・日報・書き出し（`turnlane export --json` は保存してある値をそのまま出す）、`GET /api/queue` の値は変えない。

Consequences:

- `turnlane ai --json` と MCP の `get_ai_work` で、今まで `your_turn`・`needs_input` だった項目のうち自分の番に無いもの（`handled`・`grace`・`ai_done`）が `done` になる。値の集まりは今までと同じだが、状態だけを見て「待ち」を数えていた使い手は数が変わる（意図した変更）。`GET /api/work-items` を直接読む使い手は `status` が今までどおりで、`offTurn` が増え、並びが変わるだけ。
- `TaskAiView.offTurn` と `AiItem.offTurn` は拡張に渡す型の任意のフィールドの追加なので、ADR 0017 の決定 1 に当たり `EXT_API_VERSION` は上げない。
- 猶予中の問いは、Mac の画面では自分の番の印に猶予を添えて出すが、MCP の口では `done`・理由 `grace` になる（自分の番の件数に入らないことを優先した）。

## 追記 2（2026-11-27）: 利用上限で止まったものも CLI・MCP で画面と同じに読める

PO の依頼。利用上限で止まった作業（作業項目は `done`・理由 `rate_limit`）は、Mac の画面では「利用上限」と出るが、MCP の `get_ai_work` は `done` だけで理由が無く、CLI の `turnlane ai` の英語の札は画面と違う言葉（`LIMIT`）だった。`offTurn` の規則は変えない。

1. **判定は 1 か所**: 画面（AI の画面の行）が使う core の `isLimitStop`（`status` が `done` で理由が `rate_limit`）を、頼んだタスクの AI の状態（`taskAiState` の `limit`）、CLI、MCP も使う。
2. **MCP の `get_ai_work`**: 利用上限で止まった項目は `status: "done"` のまま（状態の値は足さない）、`reason: "rate_limit"`（作業項目の理由の値のまま）を付ける。理由を付ける項目の決め方は core の `aiWorkState`（追記の 2 の `offTurnState` と、利用上限）の 1 か所。説明文にも値の意味を書く。明ける時刻は足さない（`get_ai_work` はその日の作業の要約で時刻の欄を持たず、`GET /api/work-items` も明ける時刻を返さないため）。
3. **CLI の `turnlane ai`**: 札は画面と同じ `利用上限`（`Usage limit`）。`--json` は `aiWorkState` で写し、MCP と同じ `done`・`rate_limit`（`GET /api/work-items` の値のままでもある）。
4. 頼んだタスクの AI の札は前から `limit` の状態で「AI が利用上限で停止」と出しているので、言葉は変えない（判定だけ 1 の関数にする）。
