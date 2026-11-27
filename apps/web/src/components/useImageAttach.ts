/**
 * 次の指示の入力欄に画像を落とす・貼る（ADR 0029）。落とせる所（入力の節）に付ける手と、入力欄の貼り付けの手を返す。
 * 受け取ったパスは項目の下書き（lib/detail-expand.ts）の、落とした・貼った時のカーソルの位置に入れる（パネルと広げた画面で
 * 同じ文）。状態（ドラッグ中・受け取り中・失敗）はこの部品の中だけ
 */
import {
  type ClipboardEvent,
  type DragEvent,
  type RefObject,
  useCallback,
  useRef,
  useState,
} from "react";
import type { MessageKey } from "../i18n/index.tsx";
import { getDetailDraft, setDetailDraft } from "../lib/detail-expand.ts";
import {
  checkImageFile,
  hasFiles,
  imageErrorKey,
  insertPaths,
  uploadImage,
} from "../lib/image-attach.ts";

export interface ImageAttach {
  dragging: boolean;
  busy: boolean;
  error: MessageKey | null;
  clearError: () => void;
  zoneProps: {
    onDragEnter: (e: DragEvent) => void;
    onDragOver: (e: DragEvent) => void;
    onDragLeave: (e: DragEvent) => void;
    onDrop: (e: DragEvent) => void;
  };
  onPaste: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
}

export function useImageAttach(
  workItemId: string,
  area: RefObject<HTMLTextAreaElement | null>,
): ImageAttach {
  const [dragging, setDragging] = useState(false);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<MessageKey | null>(null);
  const depth = useRef(0);

  const attach = useCallback(
    async (files: File[]) => {
      const el = area.current;
      const start = el?.selectionStart ?? getDetailDraft(workItemId).instruct.length;
      const end = el?.selectionEnd ?? start;
      setError(null);
      let firstError: MessageKey | null = null;
      const paths: string[] = [];
      setPending((n) => n + 1);
      try {
        for (const f of files) {
          const c = checkImageFile(f);
          if (c !== "ok") {
            firstError ??= imageErrorKey(c);
            continue;
          }
          const r = await uploadImage(f);
          if (r.ok) paths.push(r.path);
          else firstError ??= imageErrorKey(r.code);
        }
      } finally {
        setPending((n) => n - 1);
      }
      if (paths.length > 0) {
        const cur = getDetailDraft(workItemId).instruct;
        const next = insertPaths(cur, start, end, paths);
        setDetailDraft(workItemId, { instruct: next.text });
        // 入った後はそのまま書き続けられる（カーソルはパスの後ろ）
        requestAnimationFrame(() => {
          const a = area.current;
          if (!a) return;
          a.focus({ preventScroll: true });
          a.setSelectionRange(next.caret, next.caret);
        });
      }
      setError(firstError);
    },
    [workItemId, area],
  );

  const zoneProps = {
    onDragEnter: (e: DragEvent) => {
      if (!hasFiles(e.dataTransfer?.types)) return;
      e.preventDefault();
      depth.current++;
      setDragging(true);
    },
    onDragOver: (e: DragEvent) => {
      if (!hasFiles(e.dataTransfer?.types)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: (e: DragEvent) => {
      if (!hasFiles(e.dataTransfer?.types)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e.dataTransfer?.types)) return;
      e.preventDefault();
      depth.current = 0;
      setDragging(false);
      const files = Array.from(e.dataTransfer.files ?? []);
      if (files.length > 0) void attach(files);
    },
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    // 画像のファイルだけのときに受ける。文字も一緒なら文字の貼り付けを今までどおり（表計算のセルのように、文字と一緒に
    // 絵の写しも載せるアプリがあるため）
    const types = Array.from(e.clipboardData?.types ?? []);
    if (types.includes("text/plain")) return;
    const files = Array.from(e.clipboardData?.files ?? []).filter((f) =>
      f.type.startsWith("image/"),
    );
    if (files.length === 0) return;
    e.preventDefault();
    void attach(files);
  };

  return {
    dragging,
    busy: pending > 0,
    error,
    clearError: () => setError(null),
    zoneProps,
    onPaste,
  };
}
