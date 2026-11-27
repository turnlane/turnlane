# ADR 0025: 拡張は開いている図つきの問いを読み、答えを返せる（中身は今までどおりデーモンのメモリにだけ）

- ステータス: Accepted（PO の依頼。2026-11-26）。決定 5 が求めていた ADR 0018 の決定 1 と README の Privacy の改めは [ADR 0027](./0027-send-conversation-only-to-paired-devices.md) で行った（利用者がペアリングした端末にだけ、暗号化して送ってよい。拡張も問いの中身を保存しないことは変えない）
- 日付: 2026-11-26
- 関係: Amends [ADR 0022](./0022-ask-user-with-figures.md)（Decision 2 の「画面だけが読む」を、拡張の部品にも広げる。Decision 8 との関係は下の 5）。Amends [ADR 0015](./0015-extension-points-and-separately-licensed-additions.md)（決定 1 の部品の一覧に足す）。[ADR 0017](./0017-extension-api-version-rule.md) の決定 1 に当たるので `EXT_API_VERSION` は上げない。[ADR 0024](./0024-extension-reads-session-record-and-sends-through-answer.md) の決定 5・6 をそのまま使う

## Context

- 図つきの問い（MCP の `ask_user`。ADR 0022）の中身（問い・背景・案・図・答え）はデーモンのメモリにだけあり、読んで答えられるのは本体の画面（`GET /api/asks/:id`・`POST /api/asks/:id/answer`・`/dismiss`）だけだった。
- 拡張（ADR 0015）には、AI の作業の記録を範囲で読む口と、待ちを読む・答える口（`ai.wait`・`ai.answer`。ADR 0024）がある。図つきの問いが開いているカードでは、待ちは端末で答える待ちではない（ADR 0022 の Decision 6）ので `ai.wait` は `kind: "none"` を返し、`ai.answer` は 409 `wait_closed` になる。自分の番の一覧（`queue()`）には理由 `ask_user` と返答タスクの `askUser`（問いの ID）が出るが、問いの文・案・図を読む口も返す口も無い。
- そのため拡張が作る別の画面では、図つきの問いのカードが、選択式の問い（AskUserQuestion）や動作中に見え、読めず、答えられなかった。
- 拡張が判定を書き写すと、本体の規則（案の名前の検証、閉じ方、返答タスクとのつながり）が変わったときにずれる。

## Decision

1. **拡張は開いている問いを読める**: `ExtDeps.ai.asks` を足す。
   - `list({ workItemId? })`: 開いている問い（返したが AI 側がまだ受け取っていないものを含む）を新しい順に。ID・カード・状態（`open` / `answered`）・開いた時刻・返した時刻だけで、中身は付けない。
   - `get(askId)`: 画面の `GET /api/asks/:id` と同じ形で、図の中身の代わりに有無と大きさ（バイト数か、読めなかった理由）を返す。中身は開いている間だけ付く。
   - `figure(askId, n | "explain")`: 図と説明のページの中身を 1 つずつ（1 つ 200 KB まであるので、問いの本体と分ける）。中身は画面の枠と同じ関数（`sanitizeFigure`。core に移した）で外へ移る口を取り除いた静的な HTML / SVG。拡張が描くときも、画面と同じく sandbox（スクリプトなし）と CSP（`FIGURE_CSP`）の枠に入れる（ADR 0022 の Decision 4 は拡張にも当てはまる）。
2. **答えと閉じるは画面と同じ関数を通す**: `answer(askId, { choice?, note? })`・`dismiss(askId)` は、画面の口が呼ぶ `AskService.answer`・`dismiss` をそのまま呼ぶ（案の名前の検証、メモだけも可、メモの上限、返答タスクの閉じ方が同じ）。結果は `ExtResult`（ADR 0024）で、返した・もう閉じている（409 `ask_closed`。返した・閉じた・AI 側で打ち切られたのどれかは `get` の状態で分かる）・見つからない（404 `ask_not_found`。デーモンの再起動で消えた、控えの 1 時間を過ぎた）・入力が合わない（400 `invalid_input`）を分ける。
3. **待ちから問いが分かる**: `WaitResponse` に任意の `askUser`（カードに開いている問いのうち一番新しいものの ID）を足す。図つきの問いが開いているカードでは、`ai.wait`（と `GET /api/work-items/:id/wait`）は今までどおり `kind: "none"` で、`askUser` を見て `ai.asks` で読み、返す。端末で答える口（`ai.answer`）は今までどおり使えない（409 `wait_closed`）。本体の画面の表示は変えない（画面はこの欄を使わない）。
4. **変化の知らせは ID と状態だけ**: `subscribe(listener)` は、問いが開いた・カードが決まった・返した・AI 側が受け取った・閉じたときに `{ id, workItemId, state, live }` を渡す。本体の SSE には何も足さない（SSE に中身を載せない決まりは変えない）。開いた・閉じたは既存の `events.subscribe` の `follow_up` でも分かるが、返した瞬間と AI 側が受け取った瞬間は DB が変わらないので、この口で知らせる。
5. **本体は中身を今までどおりメモリにだけ持つ。拡張は中身を保存しない**: 本体はこれらの部品を自分から呼ばず、読んだ・返した中身を DB・spool・ログ・SSE・書き出し・バックアップに入れない（ADR 0022 の Decision 2 のまま。部品のモジュールはロガーを受け取らない）。拡張も問いの中身を自分のテーブル・ファイル・ログに保存しない（呼んだ瞬間に写して使い、捨てる）。ADR 0022 の Decision 8（ローカルだけで動き、同期は扱わない）は本体の動きについての決定で、変えない。拡張が読んだ問いの中身を Mac の外へ渡すことは、この ADR では決めない。そうする拡張を組み込むなら、ADR 0024 の決定 6 と同じく、その前に ADR 0018 の決定 1 と README の Privacy の節を改める（新しい ADR）。

## Consequences

- 拡張は本体の内部を import せずに、図つきの問いを画面と同じ規則で読み、返し、閉じられる。規則を変えるときは本体の 1 か所（`AskService`）を変えればよい。
- デーモンを再起動すると開いていた問いは消える（ADR 0022 の Decision 3）。拡張の `get`・`answer` は 404 `ask_not_found` になり、AI は端末で聞き直す。
- 返した後、AI 側の MCP のプロセスが受け取るまで（ふつうは数秒、上限 1 分）は、一覧に `answered` で残り、カードは回答待ちのまま。拡張はこの間を「返した」と出せる。
- 画面の枠の取り除きの関数を core に移した（`sanitizeFigure`・`FIGURE_CSP`）。画面の動きは変わらない。
- 番兵のテスト（`test/privacy.test.ts`、`apps/daemon/test/ext-asks.test.ts`）は、テスト用の拡張のルートから問いを読んで返し、中身が DB・WAL・ログ・SSE・spool に出ないことも確かめる。
- 型は拡張点の公開の API になる。足しただけなので `EXT_API_VERSION` は 2 のまま（ADR 0017 の決定 1）。中身は [m2-api.md](../spec/m2-api.md) 28 章。
