"use client";

/**
 * /quick — 随手记（2026-11-30 Step 1 立）
 *
 * 桌面壳用全局热键（Cmd+Shift+Space）打开这个页面，做成一个 560x320 的小窗：
 * 一句话 → 回车 → 进候选池。这是"想到什么就记一下"成本最低的入口 ——
 * 不打开完整应用、不选项目、不填字段。
 *
 * 设计取舍：
 * - 只一个 textarea + 一个按钮，不做项目选择（项目信息可以从文本里让 agent 归类，
 *   或者认领时再补）。任何多一个字段都会让"随手记"变成"又一份表单"。
 * - 提交后不跳转、不弹大 toast，只把输入框清空 + 一行"已放进候选池（N 条待认领）"，
 *   因为壳可能马上就失焦隐藏了。
 * - 浏览器直接访问也成立（/quick 可以收藏成书签），所以不强依赖桌面壳。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Loader2, Sparkles } from "lucide-react";
import { api, type Candidate } from "@/lib/api";

export default function QuickCapturePage() {
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const areaRef = useRef<HTMLTextAreaElement | null>(null);

  const refreshPending = useCallback(async () => {
    try {
      const items = (await api.listCandidates("pending")) as Candidate[];
      setPending(items.length);
    } catch {
      setPending(null);
    }
  }, []);

  useEffect(() => {
    areaRef.current?.focus();
    void refreshPending();
  }, [refreshPending]);

  const submit = useCallback(async () => {
    const value = text.trim();
    if (!value || saving) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      // 标题取首行前 40 字，完整内容进 outcome —— 候选不要求用户先想清楚标题
      const firstLine = value.split("\n")[0].trim();
      const title = firstLine.length > 40 ? `${firstLine.slice(0, 40)}…` : firstLine;
      await api.createCandidate({
        title,
        outcome: value,
        source: "manual",
        evidence: { type: "quick_capture" },
      });
      setText("");
      await refreshPending();
      setMessage("已放进候选池 — 去候选池认领后才会进成就库");
      areaRef.current?.focus();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [text, saving, refreshPending]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void submit();
    }
    if (e.key === "Escape") {
      // 桌面壳里 Esc 关窗；浏览器里清空
      setText("");
      window.close();
    }
  };

  return (
    <div className="min-h-screen bg-bg text-fg flex flex-col px-4 py-3">
      <div className="w-full max-w-[760px] mx-auto flex flex-col flex-1 min-h-0">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1.5 text-[12px] text-fg-secondary">
          <Sparkles size={12} className="text-accent" />
          随手记
        </div>
        <div className="flex items-center gap-2 text-[11px] text-fg-muted">
          {pending !== null && (
            <Link href="/candidates" className="hover:text-accent transition">
              待认领 {pending}
            </Link>
          )}
          <kbd className="px-1.5 py-0.5 rounded border border-border text-[10px]">⌘↵ 提交</kbd>
        </div>
      </div>

      <textarea
        ref={areaRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        rows={5}
        placeholder="刚做完了什么？一句话就行，例如：把分类题改成配置驱动，接入成本 2 天→2 小时"
        className="w-full h-[190px] resize-none bg-bg-secondary border border-border rounded-lg px-3 py-2.5 text-[13.5px] leading-relaxed text-fg placeholder:text-fg-muted focus:outline-none focus:border-accent/50"
      />

      <div className="mt-2 flex items-center justify-between gap-3">
        <div className="text-[11px] min-w-0 truncate">
          {error ? (
            <span className="text-danger">失败：{error}</span>
          ) : message ? (
            <span className="text-success">{message}</span>
          ) : (
            <span className="text-fg-muted">候选不会自动入库，认领后才进周报 / CV</span>
          )}
        </div>
        <button
          onClick={() => void submit()}
          disabled={!text.trim() || saving}
          className="shrink-0 text-[12px] px-3 py-1.5 rounded-md bg-accent/10 text-accent border border-accent/30 hover:bg-accent/15 disabled:opacity-40 flex items-center gap-1.5 transition"
        >
          {saving && <Loader2 size={11} className="animate-spin" />}
          记为候选
        </button>
      </div>
      </div>
    </div>
  );
}