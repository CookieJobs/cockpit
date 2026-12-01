"use client";

/**
 * 周报导入弹窗 (2026-11-29 立)。
 *
 * 为什么是两步（dry_run 预览 → 确认落库）:
 * - 周报解析会走 LLM, 一次 10-20 秒, 而且 LLM 可能多拆/拆错
 * - 直接建候选 = 用户还没看见就先污染候选池, 违背"候选永不自动入库"的产品原则
 * - 所以先 dry_run:true 只拿解析结果给用户过目, 用户点「放入候选池」才真正落库
 *
 * 解析失败时后端会走兜底行解析 (used_llm=false + warning), 这里必须显式提示,
 * 否则用户会以为 LLM 精心拆过, 直接全部认领 → 候选池变垃圾场。
 */
import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ClipboardPaste,
  Copy,
  Loader2,
  Sparkles,
  X,
} from "lucide-react";
import { api, type WeeklyImportResponse } from "@/lib/api";
import { MarkdownView } from "@/components/Markdown";
import { useToast } from "@/components/Toast";

type Step = "input" | "preview";

export function WeeklyImportModal({
  onClose,
  onImported,
}: {
  onClose: () => void;
  /** 落库成功回调 — 让候选页 mutate 重拉列表 (弹窗自己负责关闭 + toast) */
  onImported: () => void;
}) {
  const toast = useToast();
  const [step, setStep] = useState<Step>("input");
  const [text, setText] = useState("");
  const [label, setLabel] = useState("周报导入");
  // 只能作为"条目没写日期时的默认值" — 跟后端 occurred_on 语义一致
  const [occurredOn, setOccurredOn] = useState("");
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<WeeklyImportResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const busy = parsing || saving;

  // 聚焦 textarea — 打开弹窗就想让用户直接粘贴
  useEffect(() => {
    const timer = setTimeout(() => textareaRef.current?.focus(), 60);
    return () => clearTimeout(timer);
  }, []);

  // Esc 关闭 (解析/落库中不关, 避免用户误以为取消成功了)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const basePayload = () => ({
    text: text.trim(),
    label: label.trim() || undefined,
    occurred_on: occurredOn || undefined,
  });

  /** 第 ② 步: dry_run 只解析 — 不写候选池 */
  const parse = async () => {
    if (!text.trim() || parsing) return;
    setParsing(true);
    setError(null);
    try {
      const res = await api.importWeeklyReport({ ...basePayload(), dry_run: true });
      if (!res.items || res.items.length === 0) {
        setError(res.warning || "没解析出任何条目，试试把周报正文按行粘进来（每条成果一行）");
        return;
      }
      setPreview(res);
      setStep("preview");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setParsing(false);
    }
  };

  /** 第 ③ 步: dry_run:false — 这次才真正写入候选池 */
  const commit = async () => {
    if (!preview || saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await api.importWeeklyReport({ ...basePayload(), dry_run: false });
      // 本弹窗就挂在候选页上, 关闭后用户眼前就是候选池, 不需要 toast 再给跳转入口
      toast.success(`已放入候选池 ${res.created_count} 条，认领后才会进入成就库`);
      onImported();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const copyReport = async () => {
    if (!preview?.report_markdown) return;
    try {
      await navigator.clipboard.writeText(preview.report_markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // 剪贴板不可用 (非 https / 权限拒绝) — 提示用户手动选
      toast.warning("复制失败，请手动选中下方文本复制");
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-glass flex items-center justify-center p-3"
      onClick={() => {
        if (!busy) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="粘贴周报导入候选"
    >
      <div
        className="glass-strong rounded-glass-lg w-[min(920px,96vw)] max-h-[92vh] overflow-y-auto shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-glass-border/30">
          <div className="flex items-center gap-2 min-w-0">
            <ClipboardPaste size={16} className="text-accent flex-shrink-0" />
            <h2 className="text-[15px] font-semibold text-fg truncate">粘贴周报</h2>
            {/* 步骤指示 — 让用户知道自己在哪一步、后面还有几步 */}
            <div className="flex items-center gap-1 ml-2 text-[10.5px]">
              <span className={step === "input" ? "text-accent" : "text-fg-muted"}>① 粘贴</span>
              <span className="text-fg-muted/50">→</span>
              <span className={step === "preview" ? "text-accent" : "text-fg-muted"}>② 预览</span>
              <span className="text-fg-muted/50">→</span>
              <span className="text-fg-muted">③ 放入候选池</span>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={busy}
            className="text-fg-muted hover:text-fg transition p-1 rounded hover:bg-bg-tertiary disabled:opacity-40"
            title="关闭 (Esc)"
          >
            <X size={16} />
          </button>
        </div>

        {step === "input" ? (
          <>
            {/* 第 ① 步: 原文 + 标签 + 日期 */}
            <div className="px-5 pt-4">
              <label className="block text-[11px] font-semibold uppercase tracking-[0.08em] text-fg-muted mb-1.5">
                周报原文
                <span className="ml-2 normal-case font-normal text-fg-muted/70 tracking-normal">
                  钉钉 / 飞书导出或手打都行，纯文本即可
                </span>
              </label>
              <textarea
                ref={textareaRef}
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={11}
                placeholder={"本周完成：\n1. 完成登录页改版，转化率提升 5%\n2. 推动 X 项目灰度上线，覆盖 10% 用户\n..."}
                className="w-full glass rounded-glass-sm px-3 py-2.5 text-[13px] text-fg placeholder-fg-muted/60 focus:outline-none focus:border-accent/50 focus:shadow-glow-accent-sm resize-y transition"
              />
              <div className="mt-2 flex items-center justify-between text-[10.5px] text-fg-muted">
                <span>{text.trim().length} 字</span>
                <span>只抽取周报里明确写过的事实，不会编数字</span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 px-5 pt-3">
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-[0.08em] text-fg-muted mb-1.5">
                  来源标签 <span className="normal-case font-normal text-fg-muted/70 tracking-normal">（可选）</span>
                </label>
                <input
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="如：11 月第 4 周钉钉周报"
                  className="w-full glass rounded-glass-sm px-3 py-2 text-[13px] text-fg placeholder-fg-muted/60 focus:outline-none focus:border-accent/50 transition"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-[0.08em] text-fg-muted mb-1.5">
                  发生日期 <span className="normal-case font-normal text-fg-muted/70 tracking-normal">（可选，条目没写日期时用）</span>
                </label>
                <input
                  type="date"
                  value={occurredOn}
                  onChange={(e) => setOccurredOn(e.target.value)}
                  className="w-full glass rounded-glass-sm px-3 py-2 text-[13px] text-fg [color-scheme:dark] focus:outline-none focus:border-accent/50 transition"
                />
              </div>
            </div>

            {error && (
              <div className="mx-5 mt-3 rounded-glass-sm border border-danger/30 bg-danger/5 px-3 py-2 text-[12px] text-danger flex items-start gap-1.5">
                <AlertTriangle size={13} className="flex-shrink-0 mt-0.5" />
                <span className="whitespace-pre-wrap break-words">{error}</span>
              </div>
            )}

            {/* Footer */}
            <div className="flex items-center justify-between gap-2 px-5 py-4 mt-4 border-t border-glass-border/30">
              <span className="text-[10.5px] text-fg-muted">
                {parsing ? "LLM 正在拆条目，可能需要 10–20 秒…" : "先预览，确认后再放入候选池"}
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={onClose}
                  disabled={busy}
                  className="px-3 py-1.5 text-[13px] text-fg-secondary hover:text-fg rounded-glass-sm glass transition disabled:opacity-40"
                >
                  取消
                </button>
                <button
                  onClick={parse}
                  disabled={!text.trim() || busy}
                  className="px-4 py-1.5 text-[13px] font-medium bg-accent text-bg rounded-glass-sm hover:bg-accent-hover shadow-glow-accent-sm hover:shadow-glow-accent disabled:opacity-40 disabled:cursor-not-allowed disabled:shadow-none transition flex items-center gap-1.5"
                >
                  {parsing ? (
                    <>
                      <Loader2 size={13} className="animate-spin" />
                      解析中…
                    </>
                  ) : (
                    <>
                      <Sparkles size={13} />
                      解析
                    </>
                  )}
                </button>
              </div>
            </div>
          </>
        ) : (
          preview && (
            <>
              {/* 兜底解析警告 — 必须显眼, 否则用户会把粗拆结果当精拆 */}
              {(preview.used_llm === false || preview.warning) && (
                <div className="mx-5 mt-4 rounded-glass-sm border border-warning/30 bg-warning/5 px-3 py-2 text-[12px] text-warning flex items-start gap-1.5">
                  <AlertTriangle size={13} className="flex-shrink-0 mt-0.5" />
                  <div>
                    {preview.used_llm === false && (
                      <div className="font-medium">这次走的是兜底行解析（LLM 不可用），拆得比较粗，请逐条检查。</div>
                    )}
                    {preview.warning && <div className="mt-0.5 opacity-90">{preview.warning}</div>}
                  </div>
                </div>
              )}

              <div className="px-5 pt-4 pb-2">
                <div className="text-[13px] text-fg-secondary">
                  解析出 <span className="font-semibold text-accent tabular-nums">{preview.items.length}</span> 条候选
                  <span className="text-fg-muted"> · 还没写入，确认后才进候选池</span>
                </div>
              </div>

              {/* 两栏: 左条目预览, 右可复制周报草稿 */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 px-5 pb-2">
                <div className="space-y-2 md:max-h-[46vh] md:overflow-y-auto pr-1">
                  {preview.items.map((item, i) => (
                    <div
                      key={`${item.title}-${i}`}
                      className="rounded-glass-sm border border-border bg-bg-secondary/60 px-3 py-2"
                    >
                      <div className="flex items-start gap-2">
                        <span className="text-[10px] text-fg-muted font-mono flex-shrink-0 mt-0.5 tabular-nums">
                          {String(i + 1).padStart(2, "0")}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-medium text-fg">{item.title}</div>
                          {item.outcome && (
                            <div className="text-[11.5px] text-fg-muted mt-0.5 leading-relaxed">
                              {item.outcome}
                            </div>
                          )}
                          {item.cv && (
                            <div className="text-[11.5px] text-fg-secondary italic mt-1">“{item.cv}”</div>
                          )}
                          <div className="flex items-center gap-2 mt-1 text-[10.5px] text-fg-muted">
                            {item.project_hint && <span>📁 {item.project_hint}</span>}
                            {item.occurred_on && <span>📅 {item.occurred_on}</span>}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="rounded-glass-sm border border-border bg-bg-secondary/40 overflow-hidden flex flex-col md:max-h-[46vh]">
                  <div className="flex items-center justify-between px-3 py-2 border-b border-border">
                    <span className="text-[11px] font-semibold text-fg-secondary">周报草稿</span>
                    <button
                      onClick={copyReport}
                      className="text-[11px] text-accent hover:text-accent-hover flex items-center gap-1 transition"
                    >
                      {copied ? <Check size={11} /> : <Copy size={11} />}
                      {copied ? "已复制" : "复制"}
                    </button>
                  </div>
                  <div className="px-3 py-2 overflow-y-auto flex-1">
                    <MarkdownView content={preview.report_markdown} />
                  </div>
                </div>
              </div>

              {error && (
                <div className="mx-5 mt-2 rounded-glass-sm border border-danger/30 bg-danger/5 px-3 py-2 text-[12px] text-danger flex items-start gap-1.5">
                  <AlertTriangle size={13} className="flex-shrink-0 mt-0.5" />
                  <span className="whitespace-pre-wrap break-words">{error}</span>
                </div>
              )}

              {/* Footer */}
              <div className="flex items-center justify-between gap-2 px-5 py-4 mt-3 border-t border-glass-border/30">
                <button
                  onClick={() => {
                    setStep("input");
                    setError(null);
                  }}
                  disabled={saving}
                  className="px-3 py-1.5 text-[13px] text-fg-secondary hover:text-fg rounded-glass-sm glass transition disabled:opacity-40 flex items-center gap-1.5"
                >
                  <ArrowLeft size={12} />
                  返回修改
                </button>
                <div className="flex items-center gap-2">
                  <button
                    onClick={onClose}
                    disabled={saving}
                    className="px-3 py-1.5 text-[13px] text-fg-secondary hover:text-fg rounded-glass-sm glass transition disabled:opacity-40"
                  >
                    取消
                  </button>
                  <button
                    onClick={commit}
                    disabled={saving}
                    className="px-4 py-1.5 text-[13px] font-medium bg-accent text-bg rounded-glass-sm hover:bg-accent-hover shadow-glow-accent-sm hover:shadow-glow-accent disabled:opacity-40 disabled:cursor-not-allowed disabled:shadow-none transition flex items-center gap-1.5"
                  >
                    {saving ? (
                      <>
                        <Loader2 size={13} className="animate-spin" />
                        写入中…
                      </>
                    ) : (
                      <>
                        <Check size={13} />
                        放入候选池（{preview.items.length} 条）
                      </>
                    )}
                  </button>
                </div>
              </div>
            </>
          )
        )}
      </div>
    </div>
  );
}