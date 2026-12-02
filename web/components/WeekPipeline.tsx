"use client";

/**
 * WeekPipeline — 首页（2026-12-02 v3 立）
 *
 * 首页从「任务看板」改成「本周流水线」，只回答三件事：
 *   1. 有什么等我确认（候选池）
 *   2. 本周沉淀了什么（可输出的成就）
 *   3. 能不能一键出周报
 *
 * 任务与项目退到 /board —— 它们是采集来源之一，不是产品中心。
 * 轻量游戏化：本周进度环 + 连续沉淀周数 + 累计成果，不做点数/徽章/庆祝弹窗。
 */
import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import {
  ArrowRight,
  Check,
  ClipboardCopy,
  Loader2,
  Sparkles,
  X,
} from "lucide-react";
import { api, type Achievement, type Candidate } from "@/lib/api";
import { TopNav } from "./TopNav";
import { useToast } from "./Toast";

const WEEKLY_TARGET = 3;

// ===== 日期工具（本地时区，避免 lesson #19 的 UTC 偏移）=====
function startOfWeek(base = new Date()): Date {
  const d = new Date(base);
  const offset = (d.getDay() + 6) % 7; // 周一为一周开始
  d.setDate(d.getDate() - offset);
  d.setHours(0, 0, 0, 0);
  return d;
}

function addDays(base: Date, days: number): Date {
  const d = new Date(base);
  d.setDate(d.getDate() + days);
  return d;
}

function isoDate(d: Date): string {
  const m = `${d.getMonth() + 1}`.padStart(2, "0");
  const day = `${d.getDate()}`.padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function parseIso(s: string | null | undefined): Date | null {
  if (!s) return null;
  const [y, m, d] = s.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

function formatRange(start: Date): string {
  const end = addDays(start, 6);
  const sameMonth = start.getMonth() === end.getMonth();
  const left = `${start.getMonth() + 1}月${start.getDate()}日`;
  const right = sameMonth ? `${end.getDate()}日` : `${end.getMonth() + 1}月${end.getDate()}日`;
  return `${left} – ${right}`;
}

function weekKey(d: Date): string {
  return isoDate(startOfWeek(d));
}

/** 连续沉淀周数：从本周（或上周）往回数，有 ready 成果的周才算。 */
function computeStreak(readyDates: string[]): number {
  if (readyDates.length === 0) return 0;
  const weeks = new Set(readyDates.map((s) => {
    const d = parseIso(s);
    return d ? weekKey(d) : "";
  }));
  let cursor = startOfWeek();
  let streak = 0;
  if (!weeks.has(isoDate(cursor))) cursor = addDays(cursor, -7); // 本周还没沉淀不算断
  while (weeks.has(isoDate(cursor))) {
    streak += 1;
    cursor = addDays(cursor, -7);
  }
  return streak;
}

function sourceLabel(source: string): string {
  switch (source) {
    case "mcp":
      return "Agent";
    case "weekly_import":
      return "周报导入";
    case "recall":
      return "回填";
    case "task_completion":
      return "任务完成";
    default:
      return "手动";
  }
}

// ===== 小组件 =====
function ProgressRing({ value, target }: { value: number; target: number }) {
  const ratio = Math.min(1, target > 0 ? value / target : 0);
  const size = 44;
  const stroke = 4;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden className="shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgb(var(--color-border))" strokeWidth={stroke} />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={value >= target ? "rgb(var(--color-asset))" : "rgb(var(--color-accent))"}
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - ratio)}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
        style={{ transition: "stroke-dashoffset 240ms cubic-bezier(0.2,0.7,0.2,1)" }}
      />
      <text
        x="50%"
        y="50%"
        dominantBaseline="central"
        textAnchor="middle"
        className="fill-fg"
        style={{ fontSize: 11, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}
      >
        {value}/{target}
      </text>
    </svg>
  );
}

function Panel({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-glass border border-border bg-bg-secondary ${className}`}>
      {children}
    </section>
  );
}

function SectionHeader({
  title,
  count,
  hint,
  action,
}: {
  title: string;
  count?: number;
  hint?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-2 px-4 sm:px-5 h-12 border-b border-border">
      <h2 className="text-[13px] font-semibold text-fg tracking-tight">{title}</h2>
      {typeof count === "number" && count > 0 && (
        <span className="text-[11px] font-semibold tabular-nums px-1.5 py-0.5 rounded bg-accent/10 text-accent">
          {count}
        </span>
      )}
      {hint && <span className="text-[12px] text-fg-muted truncate">{hint}</span>}
      <div className="ml-auto flex items-center gap-2">{action}</div>
    </div>
  );
}

// ===== 主组件 =====
export function WeekPipeline() {
  const toast = useToast();
  const weekStart = useMemo(() => startOfWeek(), []);
  const weekStartIso = useMemo(() => isoDate(weekStart), [weekStart]);

  const { data: candidates, mutate: mutateCandidates, isLoading: loadingCandidates } = useSWR<Candidate[]>(
    "/api/candidates?status=pending",
    () => api.listCandidates("pending"),
  );
  const { data: achievements, mutate: mutateAchievements, isLoading: loadingAchievements } = useSWR<Achievement[]>(
    "/api/achievements",
    () => api.listAchievements(),
  );

  const [busyId, setBusyId] = useState<string | null>(null);
  const [report, setReport] = useState<{ markdown: string; count: number } | null>(null);
  const [composing, setComposing] = useState(false);

  const readyAll = useMemo(
    () => (achievements ?? []).filter((a) => a.cv_status === "ready"),
    [achievements],
  );
  const weekReady = useMemo(() => {
    const start = weekStartIso;
    const end = isoDate(addDays(weekStart, 6));
    return readyAll
      .filter((a) => {
        const d = a.date || "";
        return d >= start && d <= end;
      })
      .sort((a, b) => (a.date < b.date ? 1 : -1));
  }, [readyAll, weekStartIso, weekStart]);

  const streak = useMemo(() => computeStreak(readyAll.map((a) => a.date)), [readyAll]);
  const pending = candidates ?? [];

  // 按项目分组（成果展示用）
  const grouped = useMemo(() => {
    const map = new Map<string, Achievement[]>();
    for (const a of weekReady) {
      const key = a.project || "未归类";
      const list = map.get(key) ?? [];
      list.push(a);
      map.set(key, list);
    }
    return Array.from(map.entries());
  }, [weekReady]);

  const accept = useCallback(
    async (candidate: Candidate) => {
      setBusyId(candidate.id);
      try {
        const achievement = await api.acceptCandidate(candidate.id);
        await Promise.all([mutateCandidates(), mutateAchievements()]);
        const missing = achievement.unmet_reasons?.length
          ? `，但还差：${achievement.unmet_reasons.join("、")}`
          : "";
        toast.success(`已进入成就库${missing}`);
      } catch (e) {
        toast.warning(`认领失败：${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setBusyId(null);
      }
    },
    [mutateCandidates, mutateAchievements, toast],
  );

  const discard = useCallback(
    async (candidate: Candidate) => {
      setBusyId(candidate.id);
      try {
        await api.discardCandidate(candidate.id);
        await mutateCandidates();
      } catch (e) {
        toast.warning(`丢弃失败：${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setBusyId(null);
      }
    },
    [mutateCandidates, toast],
  );

  const compose = useCallback(async () => {
    setComposing(true);
    try {
      const res = await api.composeOutput({ type: "weekly", since: weekStartIso });
      setReport({ markdown: res.markdown, count: res.ready_achievement_count });
    } catch (e) {
      toast.warning(`生成失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setComposing(false);
    }
  }, [weekStartIso, toast]);

  const copyReport = useCallback(async () => {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(report.markdown);
      toast.success("周报已复制");
    } catch {
      toast.warning("复制失败，请在 preview 里手动选中复制");
    }
  }, [report, toast]);

  const loading = loadingCandidates || loadingAchievements;

  return (
    <div className="min-h-screen bg-bg text-fg">
      <TopNav
        active="week"
        right={
          <>
            <Link
              href="/quick"
              className="text-[12px] px-2.5 py-1 rounded-md border border-border text-fg-secondary hover:text-fg hover:border-border-hover transition-colors"
              title="随手记（桌面壳里 ⌘⇧Space 直接打开）"
            >
              随手记
            </Link>
            <Link
              href="/board"
              className="hidden sm:inline text-[12px] px-2.5 py-1 rounded-md text-fg-muted hover:text-fg transition-colors"
            >
              任务面板
            </Link>
          </>
        }
      />

      <main className="mx-auto max-w-[1120px] px-4 sm:px-6 py-8 space-y-6">
        {/* 页头：本周 + 进度/连续/累计 */}
        <div className="flex items-end justify-between gap-6 flex-wrap">
          <div>
            <div className="flex items-baseline gap-3">
              <h1 className="text-[26px] font-semibold tracking-tight text-fg">本周</h1>
              <span className="text-[13px] text-fg-muted tabular-nums">{formatRange(weekStart)}</span>
            </div>
            <p className="mt-1 text-[13px] text-fg-secondary">
              {pending.length > 0
                ? `${pending.length} 条等你确认`
                : "没有待确认的候选"}
              <span className="text-fg-muted"> · </span>
              本周已沉淀 {weekReady.length} 条
            </p>
          </div>

          <div className="flex items-center gap-5">
            <div className="flex items-center gap-2.5">
              <ProgressRing value={weekReady.length} target={WEEKLY_TARGET} />
              <div className="leading-tight">
                <div className="text-[11px] text-fg-muted">本周目标</div>
                <div className="text-[12px] text-fg-secondary tabular-nums">
                  {weekReady.length >= WEEKLY_TARGET ? "已达成" : `还差 ${WEEKLY_TARGET - weekReady.length} 条`}
                </div>
              </div>
            </div>
            <div className="h-8 w-px bg-border" aria-hidden />
            <div className="leading-tight">
              <div className="text-[11px] text-fg-muted">连续沉淀</div>
              <div className="text-[12px] text-asset tabular-nums font-semibold">
                {streak > 0 ? `${streak} 周` : "—"}
              </div>
            </div>
            <div className="leading-tight">
              <div className="text-[11px] text-fg-muted">累计成果</div>
              <div className="text-[12px] text-fg-secondary tabular-nums">{readyAll.length} 条</div>
            </div>
          </div>
        </div>

        {/* 1. 待确认 */}
        <Panel>
          <SectionHeader
            title="待确认"
            count={pending.length}
            hint={pending.length > 0 ? "确认后才进入成就库与周报" : undefined}
            action={
              <Link
                href="/candidates"
                className="text-[12px] text-fg-secondary hover:text-accent transition-colors flex items-center gap-1"
              >
                全部
                <ArrowRight size={12} />
              </Link>
            }
          />
          {loading ? (
            <div className="px-4 sm:px-5 py-4 space-y-3">
              {[0, 1].map((i) => (
                <div key={i} className="h-4 rounded bg-bg-tertiary animate-pulse" />
              ))}
            </div>
          ) : pending.length === 0 ? (
            <div className="px-4 sm:px-5 py-6">
              <p className="text-[13px] text-fg-secondary">
                没有待确认的候选。让 Codex / Claude Code 读一下你的文件，或粘贴上周周报，候选会出现在这里。
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Link
                  href="/candidates"
                  className="text-[12px] px-3 py-1.5 rounded-md bg-accent text-[#062018] font-medium hover:bg-accent-hover transition-colors"
                >
                  去候选池
                </Link>
                <span className="text-[12px] text-fg-muted">
                  桌面壳里按 <kbd className="px-1 py-0.5 rounded border border-border text-[11px]">⌘⇧Space</kbd> 随手记
                </span>
              </div>
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {pending.slice(0, 4).map((candidate) => {
                const busy = busyId === candidate.id;
                return (
                  <li key={candidate.id} className="px-4 sm:px-5 py-3 hover:bg-bg-tertiary/40 transition-colors">
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-[11px] text-fg-muted">
                          <span className="px-1.5 py-0.5 rounded border border-border">
                            {sourceLabel(candidate.source)}
                          </span>
                          {candidate.project_hint && <span className="truncate">{candidate.project_hint}</span>}
                          {candidate.occurred_on && <span className="tabular-nums">{candidate.occurred_on}</span>}
                        </div>
                        <div className="mt-1 text-[14px] text-fg leading-snug">{candidate.title}</div>
                        {(candidate.cv || candidate.outcome) && (
                          <div className="mt-0.5 text-[12.5px] text-fg-secondary leading-relaxed line-clamp-2">
                            {candidate.cv || candidate.outcome}
                          </div>
                        )}
                      </div>
                      <div className="shrink-0 flex items-center gap-1.5 pt-0.5">
                        <button
                          onClick={() => void accept(candidate)}
                          disabled={busy}
                          className="text-[12px] px-2.5 py-1 rounded-md border border-border text-fg-secondary hover:text-accent hover:border-accent/40 hover:bg-accent/5 disabled:opacity-50 transition-colors flex items-center gap-1"
                        >
                          {busy ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
                          认领
                        </button>
                        <button
                          onClick={() => void discard(candidate)}
                          disabled={busy}
                          className="p-1.5 rounded-md text-fg-muted hover:text-danger hover:bg-bg-tertiary transition-colors disabled:opacity-50"
                          title="丢弃（误报一键消化）"
                          aria-label={`丢弃候选：${candidate.title}`}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
              {pending.length > 4 && (
                <li className="px-4 sm:px-5 h-10 flex items-center">
                  <Link href="/candidates" className="text-[12px] text-fg-secondary hover:text-accent">
                    还有 {pending.length - 4} 条 → 去候选池
                  </Link>
                </li>
              )}
            </ul>
          )}
        </Panel>

        {/* 2. 本周成果 */}
        <Panel>
          <SectionHeader
            title="本周成果"
            count={weekReady.length}
            hint={weekReady.length > 0 ? "可直接用于周报 / 述职" : undefined}
            action={
              <Link
                href="/achievements"
                className="text-[12px] text-fg-secondary hover:text-accent transition-colors flex items-center gap-1"
              >
                成就库
                <ArrowRight size={12} />
              </Link>
            }
          />
          {loading ? (
            <div className="px-4 sm:px-5 py-4 space-y-3">
              {[0, 1].map((i) => (
                <div key={i} className="h-4 rounded bg-bg-tertiary animate-pulse" />
              ))}
            </div>
          ) : weekReady.length === 0 ? (
            <div className="px-4 sm:px-5 py-6">
              <p className="text-[13px] text-fg-secondary">
                {pending.length > 0
                  ? `本周还没有可输出的成果。先把上面的 ${pending.length} 条候选认领了，它们就会出现在这里。`
                  : "本周还没有可输出的成果。让 Agent 记录一条，或完成一个任务。"}
              </p>
              <Link
                href={pending.length > 0 ? "/candidates" : "/board"}
                className="mt-3 inline-flex text-[12px] px-3 py-1.5 rounded-md border border-border text-fg-secondary hover:text-fg hover:border-border-hover transition-colors items-center gap-1"
              >
                {pending.length > 0 ? "去候选池认领" : "去任务面板"}
                <ArrowRight size={12} />
              </Link>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {grouped.map(([project, items]) => (
                <div key={project} className="px-4 sm:px-5 py-3">
                  <div className="text-[11px] text-fg-muted mb-1.5">{project}</div>
                  <ul className="space-y-2">
                    {items.map((item) => (
                      <li key={item.id} className="flex items-start gap-3">
                        <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-asset shrink-0" aria-hidden />
                        <div className="min-w-0 flex-1">
                          <p className="text-[13.5px] text-fg leading-relaxed">{item.cv}</p>
                          <div className="mt-0.5 text-[11px] text-fg-muted tabular-nums">
                            {item.date}
                            {item.unmet_reasons.length > 0 && (
                              <span className="text-warning"> · 还差 {item.unmet_reasons.join("、")}</span>
                            )}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </Panel>

        {/* 3. 出周报 */}
        <Panel>
          <SectionHeader title="出周报" hint="只用你确认过的成果生成" />
          <div className="px-4 sm:px-5 py-4">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-baseline gap-2 text-[12.5px] min-w-0">
                <span className="text-fg-secondary tabular-nums">本周 {weekReady.length} 条可输出成果</span>
                {report && <span className="text-fg-muted tabular-nums">· 草稿用了 {report.count} 条</span>}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => void compose()}
                  disabled={composing || weekReady.length === 0}
                  className="text-[12.5px] px-3 py-1.5 rounded-md font-medium transition-colors flex items-center gap-1.5 bg-accent text-[#062018] hover:bg-accent-hover disabled:bg-bg-tertiary disabled:text-fg-muted disabled:border disabled:border-border disabled:cursor-not-allowed"
                >
                  {composing ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                  {report ? "重新生成" : "生成周报"}
                </button>
                <Link
                  href="/report"
                  className="text-[12px] px-3 py-1.5 rounded-md border border-border text-fg-secondary hover:text-fg hover:border-border-hover transition-colors flex items-center gap-1"
                >
                  周报 workspace
                  <ArrowRight size={12} />
                </Link>
              </div>
            </div>

            {report && (
              <div className="mt-4 rounded-glass border border-border bg-bg overflow-hidden">
                <div className="flex items-center justify-between h-10 px-3 border-b border-border">
                  <span className="text-[11px] text-fg-muted">周报预览 · Markdown</span>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => void copyReport()}
                      className="text-[11.5px] px-2 py-1 rounded text-fg-secondary hover:text-fg hover:bg-bg-tertiary transition-colors flex items-center gap-1"
                    >
                      <ClipboardCopy size={11} />
                      复制
                    </button>
                  </div>
                </div>
                <pre className="markdown px-4 py-3 text-[12.5px] leading-relaxed text-fg-secondary whitespace-pre-wrap break-words max-h-[45vh] overflow-auto">
                  {report.markdown}
                </pre>
              </div>
            )}

          </div>
        </Panel>

        {/* 采集入口说明（教界面，而不是装饰） */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] text-fg-muted pt-1">
          <span>采集方式：</span>
          <span>Agent 读手（Codex / Claude Code 里说「记到 cockpit」）</span>
          <span>·</span>
          <span>
            随手记 <kbd className="px-1 py-0.5 rounded border border-border text-[11px]">⌘⇧Space</kbd>
          </span>
          <span>·</span>
          <Link href="/candidates" className="hover:text-fg transition-colors">
            粘贴周报
          </Link>
        </div>
      </main>
    </div>
  );
}