"use client";

/**
 * /candidates — 候选池 (2026-11-29 立)。
 *
 * 产品定位: 候选 = 「agent/周报觉得可能值得沉淀的东西」。
 * 它跟成就库物理隔离 — 不认领就永远不进周报/CV。所以这个页面的核心动作只有一个:
 * **认领 (accept)**。所有交互设计都服务于"让用户敢认、也敢丢":
 * - 认领 = 主按钮；丢弃 = 次要（误报必须一键消化, 否则候选池会变成新负担）
 * - 编辑 CV 只在认领时生效 —— 候选本身不改写, 避免候选池变成第二个编辑台
 * - 批量操作解决周报一次导入 8 条后的重复劳动
 *
 * 数据获取: 三个状态分别拉 /api/candidates?status=xxx。
 * 为什么不用一次拉 all 前端过滤: lib/api.ts 的 listCandidates("all") 实际不带
 * status 参数, 走后端默认 pending, 拿不到 accepted/discarded。不改 api.ts 的前提下,
 * 拆成三个 SWR key 最稳, 顺便拿到三个 tab 的真实计数。
 */
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import {
  ArrowLeft,
  CalendarDays,
  Check,
  CheckSquare,
  ClipboardPaste,
  FileText,
  Loader2,
  Pencil,
  Plus,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { api, type Candidate, type CandidateStatus } from "@/lib/api";
import { DataState } from "@/components/DataState";
import { WeeklyImportModal } from "@/components/WeeklyImportModal";
import { useToast } from "@/components/Toast";
import { getVisualTone } from "@/lib/visual-system";

type Filter = CandidateStatus;

// 来源徽章: 文案用户看得懂, 颜色跟语义色对齐 (不写死 hex)
const SOURCE_META: Record<string, { label: string; className: string }> = {
  weekly_import: { label: "周报导入", className: "bg-info/10 text-info border-info/30" },
  mcp: { label: "Agent", className: "bg-accent/10 text-accent border-accent/30" },
  manual: { label: "手动", className: "bg-fg-muted/10 text-fg-secondary border-fg-muted/30" },
  recall: { label: "考古", className: "bg-asset/10 text-asset border-asset/30" },
};

const FILTERS: { key: Filter; label: string }[] = [
  { key: "pending", label: "待认领" },
  { key: "accepted", label: "已认领" },
  { key: "discarded", label: "已丢弃" },
];

function sourceMeta(source: string) {
  return SOURCE_META[source] || {
    label: source || "未知来源",
    className: "bg-bg-tertiary text-fg-muted border-border",
  };
}

function formatDay(c: Candidate): string {
  const raw = c.occurred_on || c.created_at || "";
  return raw.slice(0, 10);
}

export default function CandidatesPage() {
  const toast = useToast();
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>("pending");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [showImport, setShowImport] = useState(false);

  // 手动添加（空状态引导的一部分）
  const [manualTitle, setManualTitle] = useState("");
  const [manualOutcome, setManualOutcome] = useState("");
  const [manualSaving, setManualSaving] = useState(false);

  // 三个状态各自一份缓存 — 保证 tab 计数真实, 且切 tab 不用等网络
  const {
    data: pending,
    error: pendingError,
    isLoading: pendingLoading,
    mutate: mutatePending,
  } = useSWR<Candidate[]>(["/api/candidates", "pending"], () => api.listCandidates("pending"));
  const {
    data: accepted,
    error: acceptedError,
    isLoading: acceptedLoading,
    mutate: mutateAccepted,
  } = useSWR<Candidate[]>(["/api/candidates", "accepted"], () => api.listCandidates("accepted"));
  const {
    data: discarded,
    error: discardedError,
    isLoading: discardedLoading,
    mutate: mutateDiscarded,
  } = useSWR<Candidate[]>(["/api/candidates", "discarded"], () => api.listCandidates("discarded"));

  const counts = useMemo(
    () => ({
      pending: pending?.length || 0,
      accepted: accepted?.length || 0,
      discarded: discarded?.length || 0,
    }),
    [pending, accepted, discarded],
  );

  const currentList = filter === "pending" ? pending : filter === "accepted" ? accepted : discarded;
  const items = currentList || [];

  const refreshAll = () =>
    Promise.all([mutatePending(), mutateAccepted(), mutateDiscarded()]);

  const switchFilter = (next: Filter) => {
    setFilter(next);
    setSelected(new Set());
  };

  const toggleSelect = (id: string) => {
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectableIds = items.map((c) => c.id);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selected.has(id));
  const toggleSelectAll = () => {
    setSelected(allSelected ? new Set() : new Set(selectableIds));
  };

  /** 单条认领: 认领时把用户在卡里改过的 CV 一起交给后端 */
  const acceptOne = async (candidate: Candidate, cv?: string) => {
    setBusyId(candidate.id);
    try {
      const achievement = await api.acceptCandidate(
        candidate.id,
        cv && cv.trim() ? { cv: cv.trim() } : undefined,
      );
      setSelected((cur) => {
        const next = new Set(cur);
        next.delete(candidate.id);
        return next;
      });
      // 三份缓存一起刷新 — 否则切到「已认领」tab 看到的是旧列表/旧计数
      await refreshAll();
      if (achievement.unmet_reasons && achievement.unmet_reasons.length > 0) {
        toast.warning(
          `已进入成就库，但还差：${achievement.unmet_reasons.join("、")}`,
          "去成就库补全",
          () => router.push("/achievements"),
        );
      } else {
        toast.success("已进入成就库", "查看成就库", () => router.push("/achievements"));
      }
    } catch (e) {
      toast.warning(`认领失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusyId(null);
    }
  };

  /** 单条丢弃: 误报必须能一键消化, 不做二次确认 */
  const discardOne = async (candidate: Candidate) => {
    setBusyId(candidate.id);
    try {
      await api.discardCandidate(candidate.id);
      setSelected((cur) => {
        const next = new Set(cur);
        next.delete(candidate.id);
        return next;
      });
      await refreshAll();
      toast.info("已丢弃");
    } catch (e) {
      toast.warning(`丢弃失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusyId(null);
    }
  };

  /** 批量处理: 一次请求, 后端逐条独立事务 (一条失败不影响其它) */
  const bulkResolve = async (action: "accept" | "discard") => {
    const ids = Array.from(selected);
    if (ids.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      const res = await api.bulkResolveCandidates(
        action === "accept" ? { accept: ids } : { discard: ids },
      );
      setSelected(new Set());
      await refreshAll();
      if (action === "accept") {
        if (res.accepted_count > 0) {
          toast.success(`已认领 ${res.accepted_count} 条进入成就库`, "查看成就库", () =>
            router.push("/achievements"),
          );
        }
        // 批量认领也可能带出 unmet_reasons — 汇总告诉用户"哪些还差数据"
        const unmetCount = res.accepted.filter(
          (a) => (a.unmet_reasons || []).length > 0,
        ).length;
        if (unmetCount > 0) {
          toast.warning(`其中 ${unmetCount} 条还差数据，去成就库补全后才进周报/CV`);
        }
      } else if (res.discarded_count > 0) {
        toast.info(`已丢弃 ${res.discarded_count} 条`);
      }
      if (res.errors.length > 0) {
        toast.warning(`有 ${res.errors.length} 条处理失败（可能已被处理过），已刷新列表`);
      }
    } catch (e) {
      toast.warning(`批量处理失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBulkBusy(false);
    }
  };

  /** 手动添加 — 第三条产生候选的路径, 只出现在空状态里做冷启动引导 */
  const createManual = async () => {
    if (!manualTitle.trim() || manualSaving) return;
    setManualSaving(true);
    try {
      await api.createCandidate({
        title: manualTitle.trim(),
        outcome: manualOutcome.trim(),
        source: "manual",
      });
      setManualTitle("");
      setManualOutcome("");
      await mutatePending();
      toast.success("已加入候选池，认领后才会进入成就库");
    } catch (e) {
      toast.warning(`添加失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setManualSaving(false);
    }
  };

  const isLoading = pendingLoading || acceptedLoading || discardedLoading;
  const error = pendingError || acceptedError || discardedError;
  if (isLoading || error) {
    return <DataState loading={isLoading} error={error} onRetry={refreshAll} />;
  }

  const batchBar = filter === "pending" && items.length > 0 && (
    <div className="glass rounded-glass px-3 py-2 mb-3 flex items-center gap-2 flex-wrap">
      <button
        onClick={toggleSelectAll}
        className="flex items-center gap-1.5 text-[11.5px] text-fg-secondary hover:text-fg transition"
        title={allSelected ? "取消全选" : "全选当前待认领候选"}
      >
        {allSelected ? (
          <CheckSquare size={14} className="text-accent" />
        ) : (
          <Square size={14} className="text-fg-muted" />
        )}
        全选
      </button>
      <span className="text-[11px] text-fg-muted tabular-nums">
        {selected.size > 0 ? `已选 ${selected.size} / ${items.length} 条` : `共 ${items.length} 条待认领`}
      </span>
      <div className="flex-1" />
      <button
        onClick={() => bulkResolve("discard")}
        disabled={selected.size === 0 || bulkBusy}
        className="text-[11.5px] px-2.5 py-1 rounded text-fg-muted hover:text-danger hover:bg-danger/10 border border-transparent hover:border-danger/30 transition disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-fg-muted disabled:cursor-not-allowed flex items-center gap-1"
      >
        <Trash2 size={11} />
        批量丢弃
      </button>
      <button
        onClick={() => bulkResolve("accept")}
        disabled={selected.size === 0 || bulkBusy}
        className="text-[11.5px] px-3 py-1 rounded font-medium bg-accent/10 text-accent border border-accent/40 hover:bg-accent/20 transition disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1"
      >
        {bulkBusy ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
        批量认领
      </button>
    </div>
  );

  return (
    <div className="min-h-screen bg-bg text-fg">
      <div className="max-w-4xl mx-auto px-6 py-6">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 mb-5">
          <div className="flex items-start gap-3 min-w-0">
            <Link href="/" className="text-fg-muted hover:text-fg transition mt-1.5" title="回到看板">
              <ArrowLeft size={18} />
            </Link>
            <div>
              <h1 className="text-[20px] font-semibold flex items-center gap-2">
                候选池
                <span className="text-[11px] font-normal text-fg-muted tabular-nums">
                  {counts.pending} 条待认领
                </span>
              </h1>
              <div className="text-[13px] text-fg-muted mt-0.5">
                Agent 和你的周报把可能值得沉淀的东西放在这里，认领后才进入成就库、才会进周报/CV
              </div>
            </div>
          </div>
          <div className="flex items-center gap-3 flex-shrink-0">
            <Link
              href="/achievements"
              className="text-[12px] text-fg-muted hover:text-fg transition hidden sm:block"
            >
              成就库
            </Link>
            <button
              onClick={() => setShowImport(true)}
              className="text-[12px] px-3 py-1.5 rounded-glass-sm font-medium bg-accent/10 text-accent border border-accent/40 hover:bg-accent/20 transition flex items-center gap-1.5"
            >
              <ClipboardPaste size={12} />
              粘贴周报
            </button>
          </div>
        </div>

        {/* 状态过滤 — 默认待认领, 三个 tab 带真实计数 */}
        <div className="flex items-center gap-1.5 mb-4">
          {FILTERS.map((f) => {
            const active = filter === f.key;
            return (
              <button
                key={f.key}
                onClick={() => switchFilter(f.key)}
                className={`text-[12px] px-3 py-1.5 rounded-full transition flex items-center gap-1.5 ${
                  active
                    ? getVisualTone("interaction")
                    : "text-fg-muted hover:text-fg border border-transparent hover:bg-bg-tertiary"
                }`}
              >
                {f.label}
                <span
                  className={`text-[10px] tabular-nums ${active ? "opacity-80" : "text-fg-muted"}`}
                >
                  {counts[f.key]}
                </span>
              </button>
            );
          })}
        </div>

        {batchBar}

        {/* 卡片列表 */}
        {items.length > 0 ? (
          <div className="space-y-3">
            {items.map((candidate) => (
              <CandidateCard
                key={candidate.id}
                candidate={candidate}
                busy={busyId === candidate.id || bulkBusy}
                selectable={filter === "pending"}
                selected={selected.has(candidate.id)}
                onToggleSelect={() => toggleSelect(candidate.id)}
                onAccept={(cv) => acceptOne(candidate, cv)}
                onDiscard={() => discardOne(candidate)}
              />
            ))}
          </div>
        ) : filter === "pending" ? (
          <EmptyPendingState
            title={manualTitle}
            outcome={manualOutcome}
            saving={manualSaving}
            onTitleChange={setManualTitle}
            onOutcomeChange={setManualOutcome}
            onSubmit={createManual}
            onOpenImport={() => setShowImport(true)}
          />
        ) : (
          <div className="glass rounded-glass p-10 text-center space-y-2">
            <div className="text-[26px]">{filter === "accepted" ? "✅" : "🗑️"}</div>
            <div className="text-[14px] text-fg-secondary">
              {filter === "accepted" ? "还没有已认领的候选" : "还没有已丢弃的候选"}
            </div>
            <div className="text-[12px] text-fg-muted">
              {filter === "accepted"
                ? "在「待认领」里点认领，候选才会进入成就库"
                : "丢弃的候选会留在这里，方便你回看自己丢过什么"}
            </div>
          </div>
        )}

        {/* 底部批量入口 — 列表长的时候不用滚回顶部 */}
        {filter === "pending" && items.length > 0 && selected.size > 0 && (
          <div className="mt-3 flex items-center justify-end gap-2">
            <span className="text-[11px] text-fg-muted mr-auto tabular-nums">
              已选 {selected.size} 条
            </span>
            <button
              onClick={() => bulkResolve("discard")}
              disabled={bulkBusy}
              className="text-[11.5px] px-3 py-1.5 rounded text-fg-muted hover:text-danger hover:bg-danger/10 border border-transparent hover:border-danger/30 transition disabled:opacity-40 flex items-center gap-1"
            >
              <Trash2 size={11} />
              批量丢弃
            </button>
            <button
              onClick={() => bulkResolve("accept")}
              disabled={bulkBusy}
              className="text-[11.5px] px-3 py-1.5 rounded font-medium bg-accent/10 text-accent border border-accent/40 hover:bg-accent/20 transition disabled:opacity-40 flex items-center gap-1"
            >
              {bulkBusy ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
              批量认领
            </button>
          </div>
        )}
      </div>

      {showImport && (
        <WeeklyImportModal
          onClose={() => setShowImport(false)}
          onImported={() => {
            // 导入成功后跳回待认领, 否则用户停在旧 tab 会以为没导入成功
            switchFilter("pending");
            refreshAll();
          }}
        />
      )}
    </div>
  );
}

// ===== 单条候选卡 =====

function CandidateCard({
  candidate,
  busy,
  selectable,
  selected,
  onToggleSelect,
  onAccept,
  onDiscard,
}: {
  candidate: Candidate;
  busy: boolean;
  selectable: boolean;
  selected: boolean;
  onToggleSelect: () => void;
  onAccept: (cv?: string) => void;
  onDiscard: () => void;
}) {
  // 编辑 CV 只影响"认领时传给后端的 cv" — 候选本身没有 update API, 也不该有:
  // 候选是 agent/周报的原始提交, 用户想改的是"我认可后的版本"。
  const [editing, setEditing] = useState(false);
  const [draftCv, setDraftCv] = useState(candidate.cv);

  const meta = sourceMeta(candidate.source);
  const evidence = candidate.evidence || {};
  const evidencePath = typeof evidence.path === "string" ? evidence.path : "";
  const evidenceLabel = typeof evidence.label === "string" ? evidence.label : "";
  const evidenceExcerpt = typeof evidence.excerpt === "string" ? evidence.excerpt : "";
  const hasEvidence = Boolean(evidencePath || evidenceLabel || evidenceExcerpt);

  const startEdit = () => {
    setDraftCv(candidate.cv);
    setEditing(true);
  };
  const cancelEdit = () => {
    setDraftCv(candidate.cv);
    setEditing(false);
  };

  return (
    <div className={`glass rounded-glass p-4 transition ${selected ? "ring-1 ring-accent/40" : ""}`}>
      {/* 头部: 来源 / 项目 / 日期 / 状态 */}
      <div className="flex items-center gap-2 flex-wrap mb-2">
        <span className={`text-[10px] px-1.5 py-0.5 rounded-full border font-medium ${meta.className}`}>
          {meta.label}
        </span>
        {candidate.project_hint && (
          <span className="text-[11px] text-fg-secondary flex items-center gap-1">
            <FileText size={10} className="opacity-70" />
            {candidate.project_hint}
          </span>
        )}
        <span className="text-[10.5px] text-fg-muted flex items-center gap-1 tabular-nums">
          <CalendarDays size={10} className="opacity-70" />
          {formatDay(candidate)}
        </span>
        <div className="flex-1" />
        {candidate.status === "accepted" && (
          <span className="text-[10px] px-1.5 py-0.5 rounded-full border border-success/30 bg-success/10 text-success">
            已认领
          </span>
        )}
        {candidate.status === "discarded" && (
          <span className="text-[10px] px-1.5 py-0.5 rounded-full border border-border bg-bg-tertiary text-fg-muted">
            已丢弃
          </span>
        )}
      </div>

      {/* 标题 + 原始结果 + CV */}
      <h3 className="text-[15px] font-semibold text-fg leading-snug">{candidate.title}</h3>
      {candidate.outcome && (
        <p className="text-[13px] text-fg-secondary mt-1 leading-relaxed whitespace-pre-wrap break-words">
          {candidate.outcome}
        </p>
      )}
      {candidate.cv && !editing && (
        <p className="text-[12px] text-fg-muted italic mt-1 leading-relaxed">CV：{candidate.cv}</p>
      )}

      {/* 证据行 — 让用户认领前能看到"这条从哪来的" */}
      <div className="mt-2 text-[11px] text-fg-muted flex items-start gap-1.5">
        <span className="flex-shrink-0 opacity-80">📎</span>
        {hasEvidence ? (
          <span className="min-w-0 break-all">
            {evidencePath && (
              <>
                <span className="text-fg-secondary">来源：</span>
                <span className="font-mono text-[10.5px]">{evidencePath}</span>
              </>
            )}
            {!evidencePath && evidenceLabel && (
              <>
                <span className="text-fg-secondary">来源：</span>
                {evidenceLabel}
              </>
            )}
            {evidencePath && evidenceLabel && <span className="mx-1.5 opacity-40">·</span>}
            {evidencePath && evidenceLabel && <span>{evidenceLabel}</span>}
            {evidenceExcerpt && (
              <span className={evidencePath || evidenceLabel ? "block mt-0.5" : ""}>
                <span className="text-fg-secondary">摘录：</span>
                <span className="italic">“{evidenceExcerpt}”</span>
              </span>
            )}
          </span>
        ) : (
          <span>无证据</span>
        )}
      </div>

      {/* 编辑 CV — 只保存到"待认领的 cv", 点认领时生效 */}
      {editing && (
        <div className="mt-2.5 space-y-1.5">
          <textarea
            value={draftCv}
            onChange={(e) => setDraftCv(e.target.value)}
            rows={2}
            placeholder="写一句简历级陈述，例如：主导登录链路重构，转化率提升 5%"
            className="w-full glass rounded-glass-sm px-2.5 py-2 text-[12.5px] text-fg placeholder-fg-muted/60 focus:outline-none focus:border-accent/50 resize-none transition"
          />
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => onAccept(draftCv)}
              disabled={busy}
              className="text-[11px] px-2.5 py-1 rounded bg-accent/10 text-accent border border-accent/40 hover:bg-accent/20 transition disabled:opacity-40 flex items-center gap-1"
            >
              <Check size={10} />
              用这个 CV 认领
            </button>
            <button
              onClick={cancelEdit}
              disabled={busy}
              className="text-[11px] px-2 py-1 rounded text-fg-muted hover:text-fg transition disabled:opacity-40 flex items-center gap-1"
            >
              <X size={10} />
              取消
            </button>
            <span className="text-[10px] text-fg-muted/70">只作为认领后的 CV，不改候选原文</span>
          </div>
        </div>
      )}

      {/* 操作区: 候选页是只读视图, 只有 pending 可操作 */}
      {candidate.status === "pending" && (
        <div className="mt-3 pt-2.5 border-t border-border/60 flex items-center gap-1.5 flex-wrap">
          {selectable && (
            <button
              onClick={onToggleSelect}
              className="flex items-center gap-1 text-[11px] text-fg-muted hover:text-fg transition mr-1"
              title={selected ? "取消选择" : "选择这条候选"}
            >
              {selected ? (
                <CheckSquare size={13} className="text-accent" />
              ) : (
                <Square size={13} />
              )}
              选择
            </button>
          )}
          <div className="flex-1" />
          {!editing && (
            <button
              onClick={startEdit}
              disabled={busy}
              className="text-[11.5px] px-2.5 py-1 rounded text-fg-muted hover:text-fg hover:bg-bg-tertiary transition disabled:opacity-40 flex items-center gap-1"
            >
              <Pencil size={10} />
              编辑 CV
            </button>
          )}
          <button
            onClick={onDiscard}
            disabled={busy}
            className="text-[11.5px] px-2.5 py-1 rounded text-fg-muted hover:text-danger hover:bg-danger/10 border border-transparent hover:border-danger/30 transition disabled:opacity-40 flex items-center gap-1"
          >
            <Trash2 size={10} />
            丢弃
          </button>
          <button
            onClick={() => onAccept(editing ? draftCv : undefined)}
            disabled={busy}
            className="text-[12px] px-3.5 py-1 rounded font-medium bg-accent text-bg hover:bg-accent-hover shadow-glow-accent-sm hover:shadow-glow-accent disabled:opacity-40 disabled:shadow-none disabled:cursor-not-allowed transition flex items-center gap-1"
          >
            {busy ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} strokeWidth={2.5} />}
            认领
          </button>
        </div>
      )}
    </div>
  );
}

// ===== 空状态 — 冷启动时告诉用户候选从哪来 =====

function EmptyPendingState({
  title,
  outcome,
  saving,
  onTitleChange,
  onOutcomeChange,
  onSubmit,
  onOpenImport,
}: {
  title: string;
  outcome: string;
  saving: boolean;
  onTitleChange: (v: string) => void;
  onOutcomeChange: (v: string) => void;
  onSubmit: () => void;
  onOpenImport: () => void;
}) {
  return (
    <div className="glass rounded-glass p-6">
      <div className="text-center space-y-1.5 mb-5">
        <div className="text-[26px]">🗂️</div>
        <div className="text-[15px] text-fg font-medium">候选池是空的</div>
        <div className="text-[12.5px] text-fg-muted">
          候选是「可能值得沉淀」的原料，认领后才变成成就。它有三个来源：
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mb-5">
        <div className="rounded-glass-sm border border-border bg-bg-secondary/60 p-3">
          <div className="text-[12.5px] font-medium text-fg-secondary mb-1">① 让 Agent 提交</div>
          <div className="text-[11.5px] text-fg-muted leading-relaxed">
            在 Codex / Claude Code 里说「记到 cockpit」，它会把读到的工作成果提交成候选
          </div>
        </div>
        <button
          onClick={onOpenImport}
          className="rounded-glass-sm border border-border bg-bg-secondary/60 p-3 text-left hover:border-accent/40 hover:bg-accent/5 transition"
        >
          <div className="text-[12.5px] font-medium text-fg-secondary mb-1">
            ② 粘贴周报 <span className="text-accent">→</span>
          </div>
          <div className="text-[11.5px] text-fg-muted leading-relaxed">
            把钉钉 / 飞书周报原文粘进来，一次拆成多条候选
          </div>
        </button>
        <div className="rounded-glass-sm border border-border bg-bg-secondary/60 p-3">
          <div className="text-[12.5px] font-medium text-fg-secondary mb-1">③ 手动添加</div>
          <div className="text-[11.5px] text-fg-muted leading-relaxed">
            下面直接写一条，适合会议、沟通这类 agent 看不见的工作
          </div>
        </div>
      </div>

      {/* 手动添加表单一 标题必填, 结果描述可后补 */}
      <div className="rounded-glass-sm border border-border bg-bg-secondary/40 p-3.5">
        <div className="text-[11px] uppercase tracking-[0.08em] text-fg-muted font-semibold mb-2">
          手动添加一条候选
        </div>
        <div className="space-y-2">
          <input
            value={title}
            onChange={(e) => onTitleChange(e.target.value)}
            placeholder="做了什么（标题）— 如：重构登录鉴权链路"
            className="w-full glass rounded-glass-sm px-2.5 py-2 text-[13px] text-fg placeholder-fg-muted/60 focus:outline-none focus:border-accent/50 transition"
          />
          <textarea
            value={outcome}
            onChange={(e) => onOutcomeChange(e.target.value)}
            rows={2}
            placeholder="结果描述（可选）— 有什么可量化的结果、影响了谁"
            className="w-full glass rounded-glass-sm px-2.5 py-2 text-[13px] text-fg placeholder-fg-muted/60 focus:outline-none focus:border-accent/50 resize-none transition"
          />
          <div className="flex items-center justify-between">
            <span className="text-[10.5px] text-fg-muted">
              不会自动变成成就 — 加进来之后还要你自己点认领
            </span>
            <button
              onClick={onSubmit}
              disabled={!title.trim() || saving}
              className="text-[12px] px-3 py-1 rounded font-medium bg-accent/10 text-accent border border-accent/40 hover:bg-accent/20 transition disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1"
            >
              {saving ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />}
              加入候选池
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}