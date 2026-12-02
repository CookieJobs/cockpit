"use client";

/**
 * /achievements — 成就库 (2026-07-28 v2 立项目层级)。
 *
 * 旧版 (v1): 一级 = 按日期分组, 每个成就挂一个 project 徽章 — 项目维度看不见
 * 新版 (v2): 一级 = 按项目分组 (project card), 二级 = 按日期分组
 *   - 用户能一眼看清"我在哪些项目上有沉淀"
 *   - 复用 projectEmoji 跟 /today 风格一致
 *   - 跟 /today 项目的"已沉淀 N · 7 天内" 子区呼应, 但这里是全量视图
 *
 * 排序: 项目按 ready 数 desc (最近沉淀最多的项目最显眼)
 * 折叠: localStorage 持久化每个项目的展开/收起, 默认全部展开
 */
import useSWR from "swr";
import { api, type Achievement, type Project, projectEmoji } from "@/lib/api";
import {
  Check,
  CheckCircle2,
  Circle,
  AlertCircle,
  Edit2,
  Undo2,
  Trash2,
  Loader2,
  ChevronDown,
  ListTree,
  Clock,
  Search,
  Copy,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { DataState } from "@/components/DataState";
import { useToast } from "@/components/Toast";
import { TopNav } from "@/components/TopNav";

type StatusFilter = "all" | "needs_data" | "pending" | "ready";
// v0.4.1 立: 视图模式 — 按项目分组 vs 按时间倒序
type ViewMode = "project" | "timeline";

// 项目级聚合
interface ProjectGroup {
  project: string; // 项目名 (snapshot)
  project_id: string | null; // 一些成就是孤儿的 (project 被删了), id 为 null
  // 2026-08-11: 同步项目的自定义 emoji (跟主看板一致), null = 用 hash 兜底
  emoji: string | null;
  ready: number;
  pending: number;
  needs_data: number;
  total: number;
  items: Achievement[]; // 全部, 在内部再按日期分组
}

const COLLAPSED_KEY = "cockpit_achievements_collapsed_projects";
// v0.4.1 立: 视图模式持久化 key
const VIEW_MODE_KEY = "cockpit_achievements_view_mode";

export default function AchievementsPage() {
  const [filter, setFilter] = useState<StatusFilter>("all");
  // v0.4.1 立: 视图模式 (localStorage 持久化)
  const [viewMode, setViewMode] = useState<ViewMode>("project");
  useEffect(() => {
    try {
      const stored = localStorage.getItem(VIEW_MODE_KEY);
      if (stored === "project" || stored === "timeline") setViewMode(stored);
    } catch {
      /* ignore */
    }
  }, []);
  const updateViewMode = (m: ViewMode) => {
    setViewMode(m);
    try {
      localStorage.setItem(VIEW_MODE_KEY, m);
    } catch {
      /* ignore */
    }
  };
  // 2026-12-03 v3: 一次取全量，过滤与搜索放到客户端 ——
  // 好处是状态计数永远准确（服务端过滤会让"全部 N"变成"当前筛选 N"，用户没法判断规模）。
  const { data: allItems, error, isLoading, mutate } = useSWR<Achievement[]>(
    ["/api/achievements"],
    () => api.listAchievements()
  );
  const [query, setQuery] = useState("");
  const items = useMemo(() => {
    let list = allItems || [];
    if (filter !== "all") list = list.filter((a) => a.cv_status === filter);
    const q = query.trim().toLowerCase();
    if (q) {
      list = list.filter((a) =>
        [a.title, a.cv, a.outcome, a.project].some((field) =>
          (field || "").toLowerCase().includes(q)
        )
      );
    }
    return list;
  }, [allItems, filter, query]);
  const stats = useMemo(() => {
    const s: Record<StatusFilter, number> = { all: 0, ready: 0, needs_data: 0, pending: 0 };
    for (const a of allItems || []) {
      s.all += 1;
      if (a.cv_status === "ready") s.ready += 1;
      else if (a.cv_status === "needs_data") s.needs_data += 1;
      else s.pending += 1;
    }
    return s;
  }, [allItems]);

  // 2026-08-11: 顺手 fetch projects 拿 emoji, 让成就页也跟主看板视觉一致。
  // 关键: 同一个 SWR key 全局共享, 主看板改了 emoji 后成就页会一起更新 (无需手动 revalidate)。
  const { data: projects } = useSWR<Project[]>("/api/projects", () => api.listProjects());
  const projectsById = useMemo(() => {
    const m = new Map<string, Project>();
    for (const p of projects || []) m.set(p.id, p);
    return m;
  }, [projects]);

  // 折叠状态 — 哪些 project 是收起的
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    try {
      const stored = localStorage.getItem(COLLAPSED_KEY);
      if (stored) setCollapsed(new Set(JSON.parse(stored)));
    } catch {
      /* ignore */
    }
  }, []);
  const toggleProject = (key: string) => {
    setCollapsed((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(Array.from(next)));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  // ===== 按项目聚合 =====
  const projectGroups = useMemo<ProjectGroup[]>(() => {
    const map = new Map<string, ProjectGroup>();
    for (const a of items || []) {
      // group key: project name (id 可能为空, 用 name 作主键)
      const key = a.project || "(未命名项目)";
      let g = map.get(key);
      if (!g) {
        g = {
          project: a.project || "(未命名项目)",
          project_id: a.project_id || null,
          emoji: (a.project_id && projectsById.get(a.project_id)?.emoji) || null,
          ready: 0,
          pending: 0,
          needs_data: 0,
          total: 0,
          items: [],
        };
        map.set(key, g);
      }
      g.items.push(a);
      g.total += 1;
      if (a.cv_status === "ready") g.ready += 1;
      else if (a.cv_status === "needs_data") g.needs_data += 1;
      else g.pending += 1;
    }
    // 排序: ready 数 desc, 然后 total desc, 然后 project 名 asc
    return Array.from(map.values()).sort((a, b) => {
      if (b.ready !== a.ready) return b.ready - a.ready;
      if (b.total !== a.total) return b.total - a.total;
      return a.project.localeCompare(b.project);
    });
  }, [items, projectsById]);

  if (isLoading || error) {
    return <DataState loading={isLoading} error={error} onRetry={() => mutate()} />;
  }

  return (
    <div className="min-h-screen bg-bg text-fg">
      <TopNav active="assets" />
      <div className="max-w-4xl mx-auto p-6">
        {/* 页头：标题 + 一眼可见的资产规模（数字可直接点成筛选） */}
        <div className="flex items-end justify-between gap-6 mb-5 flex-wrap">
          <div>
            <h1 className="text-[20px] font-semibold tracking-tight">成就库</h1>
            <p className="mt-1 text-[12.5px] text-fg-muted">
              只收你确认过的成果 · 周报、月度总结、述职与 CV 都从这里取
            </p>
          </div>
          <div className="flex items-center gap-4 text-[12px] tabular-nums">
            <span className="text-fg-secondary">{projectGroups.length} 个项目 · 共 {stats.all} 条</span>
            <span className="text-success">可输出 {stats.ready}</span>
            <span className="text-warning">还差数据 {stats.needs_data}</span>
            <span className="text-fg-muted">草稿 {stats.pending}</span>
          </div>
        </div>

        {/* 工具条：搜索 + 视图 + 状态筛选（全部是对象维度，不再混动作） */}
        <div className="flex items-center gap-2 mb-4 flex-wrap">
          <div className="relative min-w-[200px] max-w-[300px] flex-1">
            <Search
              size={13}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-muted pointer-events-none"
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索成果 / 项目"
              aria-label="搜索成就"
              className="w-full h-8 pl-8 pr-3 rounded-md bg-bg-secondary border border-border text-[12.5px] text-fg placeholder:text-fg-muted focus:outline-none focus:border-accent/50 transition-colors"
            />
          </div>

          <div
            className="flex items-center gap-0.5 rounded-md border border-border bg-bg-secondary p-0.5"
            role="group"
            aria-label="视图"
          >
            {([
              { k: "project", label: "按项目", icon: ListTree },
              { k: "timeline", label: "按时间", icon: Clock },
            ] as { k: ViewMode; label: string; icon: typeof ListTree }[]).map((it) => (
              <button
                key={it.k}
                onClick={() => updateViewMode(it.k)}
                aria-pressed={viewMode === it.k}
                className={`h-7 px-2.5 rounded text-[12px] transition-colors flex items-center gap-1.5 ${
                  viewMode === it.k
                    ? "bg-bg-tertiary text-fg"
                    : "text-fg-muted hover:text-fg"
                }`}
                title={
                  it.k === "project"
                    ? "按项目分组看，适合『我在哪些项目上有沉淀』"
                    : "按时间倒序拉平，适合『最近干了啥』"
                }
              >
                <it.icon size={11} />
                {it.label}
              </button>
            ))}
          </div>

          <div
            className="ml-auto flex items-center gap-0.5 rounded-md border border-border bg-bg-secondary p-0.5"
            role="group"
            aria-label="状态筛选"
          >
            {([
              { k: "all", label: "全部" },
              { k: "needs_data", label: "还差数据" },
              { k: "pending", label: "草稿" },
              { k: "ready", label: "可输出" },
            ] as { k: StatusFilter; label: string }[]).map((it) => (
              <button
                key={it.k}
                onClick={() => setFilter(it.k)}
                aria-pressed={filter === it.k}
                className={`h-7 px-2.5 rounded text-[12px] transition-colors ${
                  filter === it.k
                    ? "bg-bg-tertiary text-fg"
                    : "text-fg-muted hover:text-fg"
                }`}
              >
                {it.label}
                {it.k !== "all" && (
                  <span className="ml-1.5 text-[11px] tabular-nums opacity-70">{stats[it.k]}</span>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* v0.4.1 立: 按时间倒序拉平视图 (跨项目)
            2026-11-29 修: 以前时间视图下面还会继续渲染一遍项目分组（少了一个 else），
            两种视图同时出现、内容重复。现在严格二选一。 */}
        {viewMode === "timeline" ? (
          items && items.length > 0 ? (
            <TimelineView items={items} mutate={mutate} projectsById={projectsById} />
          ) : (
            <div className="rounded-lg border border-border bg-bg-secondary p-8 text-center text-[13px] text-fg-muted">
              这段时间还没有沉淀的成就
            </div>
          )
        ) : projectGroups.length === 0 ? (
          <div className="rounded-lg border border-border bg-bg-secondary p-8 text-center space-y-3">
            <div className="text-[15px] text-fg-secondary font-medium">还没有成就</div>
            <div className="mx-auto max-w-[52ch] text-[13px] text-fg-muted leading-relaxed">
              成就只从两条路进来：在候选池认领 Agent / 周报提交的成果，或在任务完成时沉淀。
            </div>
            <div className="flex items-center justify-center gap-2 pt-1">
              <Link
                href="/candidates"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12px] font-medium bg-accent text-[#062018] hover:bg-accent-hover transition"
              >
                去候选池
              </Link>
              <Link
                href="/board"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12px] text-fg-secondary border border-border hover:text-fg hover:border-border-hover transition"
              >
                打开任务面板
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {projectGroups.map((g) => {
              const key = g.project;
              const isCollapsed = collapsed.has(key);
              return (
                <ProjectSection
                  key={key}
                  group={g}
                  collapsed={isCollapsed}
                  onToggle={() => toggleProject(key)}
                  onMutate={mutate}
                  projectsById={projectsById}
                />
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// ===== Project Section =====

function ProjectSection({
  group,
  collapsed,
  onToggle,
  onMutate,
  projectsById,
}: {
  group: ProjectGroup;
  collapsed: boolean;
  onToggle: () => void;
  onMutate: () => void;
  // 2026-08-11: 传 projects map 进来, 让单个成就卡 (AchievementItem) 也能查到项目 emoji
  projectsById: Map<string, Project>;
}) {
  // 按日期分组 (二级)
  const dateGroups: Record<string, Achievement[]> = {};
  for (const a of group.items) {
    dateGroups[a.date] = dateGroups[a.date] || [];
    dateGroups[a.date].push(a);
  }

  return (
    // v3 (2026-12-03): 扁平化 —— 不再是"卡里套卡"，项目只是分组，一行一条成果
    <section className="rounded-glass border border-border bg-bg-secondary overflow-hidden">
      <button
        onClick={onToggle}
        aria-expanded={!collapsed}
        className="w-full flex items-center gap-3 h-12 px-4 hover:bg-bg-tertiary/60 transition-colors text-left"
      >
        <span className="text-[16px] flex-shrink-0" aria-hidden>
          {projectEmoji({ id: group.project_id, emoji: group.emoji })}
        </span>
        <span className="flex-1 min-w-0 flex items-baseline gap-2">
          <span className="text-[13.5px] font-semibold text-fg truncate">{group.project}</span>
          <span className="text-[11.5px] text-fg-muted tabular-nums shrink-0 flex items-center gap-2">
            <span>{group.total} 条</span>
            {group.ready > 0 && (
              <span className="text-success inline-flex items-center gap-0.5" title="可输出">
                <CheckCircle2 size={10} aria-hidden />
                {group.ready}
              </span>
            )}
            {group.needs_data > 0 && (
              <span className="text-warning inline-flex items-center gap-0.5" title="还差数据">
                <AlertCircle size={10} aria-hidden />
                {group.needs_data}
              </span>
            )}
            {group.pending > 0 && (
              <span className="text-fg-muted inline-flex items-center gap-0.5" title="草稿">
                <Circle size={10} aria-hidden />
                {group.pending}
              </span>
            )}
          </span>
        </span>
        <ChevronDown
          size={14}
          className={`text-fg-muted transition-transform flex-shrink-0 ${collapsed ? "" : "rotate-180"}`}
        />
      </button>

      {!collapsed && (
        <div className="border-t border-border">
          {Object.entries(dateGroups)
            .sort(([a], [b]) => b.localeCompare(a))
            .map(([date, list]) => (
              <div key={date}>
                <div className="flex items-center gap-2 h-8 px-4 bg-bg/40">
                  <span className="text-[11.5px] text-fg-muted tabular-nums">{date}</span>
                  <span className="text-[11px] text-fg-muted/70 tabular-nums">{list.length}</span>
                </div>
                <ul className="divide-y divide-border/70">
                  {list.map((a) => (
                    <AchievementItem
                      key={a.id}
                      a={a}
                      onMutate={onMutate}
                      emoji={(a.project_id && projectsById.get(a.project_id)?.emoji) || null}
                    />
                  ))}
                </ul>
              </div>
            ))}
        </div>
      )}
    </section>
  );
}

// ===== Achievement Item =====

/**
 * needs_data 的原因 chip (2026-11-29 立)。
 *
 * 之前只显示「📊 还差数据」——用户知道状态却不知道差什么, 只能猜。
 * 后端现在会把真实原因算出来 (缺少结果描述 / CV 尚未确认 / 存在无来源事实 ...),
 * 这里直接用 warning 色 chip 展示, 让用户知道下一步补哪。
 */
function UnmetReasons({ reasons }: { reasons: string[] }) {
  if (!reasons || reasons.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1 mt-1.5">
      <span className="text-[10px] text-warning/80">还差：</span>
      {reasons.map((reason) => (
        <span
          key={reason}
          className="text-[10px] px-1.5 py-0.5 rounded border border-warning/30 bg-warning/5 text-warning"
          title={reason}
        >
          {reason}
        </span>
      ))}
    </div>
  );
}

function AchievementItem({
  a,
  onMutate,
  emoji,
}: {
  a: Achievement;
  onMutate: () => void;
  // 2026-08-11: 项目级 emoji (null = 用 hash 兜底), 跟主看板一致
  emoji: string | null;
}) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [editCv, setEditCv] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const unmetReasons = a.unmet_reasons || [];

  const startEdit = () => {
    setEditCv(a.cv);
    setEditing(true);
  };
  const saveEdit = async () => {
    await api.updateAchievement(a.id, { cv: editCv });
    setEditing(false);
    onMutate();
  };
  const undo = async () => {
    if (!confirm("撤销这个成就？任务会恢复到进行中状态。")) return;
    await api.undoAchievement(a.id);
    onMutate();
  };

  /**
   * 确认 CV (2026-11-29 立): needs_data → ready 的唯一 UI 通道。
   * 为什么需要按钮而不是自动确认: 确认 = 用户对"这句话就是我愿意放进简历的"负责,
   * 自动确认等于把 AI 生成的内容当用户主张, 破坏 provenance 边界。
   */
  const confirmCv = async () => {
    if (confirming) return;
    setConfirming(true);
    try {
      const updated = await api.confirmAchievement(a.id);
      onMutate();
      if (updated.cv_status === "needs_data" && (updated.unmet_reasons || []).length > 0) {
        toast.warning(`CV 已确认，但还差：${updated.unmet_reasons.join("、")}`);
      } else if (updated.cv_status === "needs_data") {
        toast.warning("CV 已确认，但这条成就仍需要补充数据后才能进入周报/CV");
      } else {
        toast.success("CV 已确认，这条成就可用于周报/CV");
      }
    } catch (e) {
      toast.warning(`确认失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setConfirming(false);
    }
  };

  /**
   * 删除没有关联任务的成就 (2026-11-29 立)。
   * 历史回填 / 候选认领出来的成就 task_id 为 null, 没有"撤销回任务"的语义,
   * 所以按钮换成删除; 有任务的成就仍走 undo (恢复任务), 不用删除。
   */
  const remove = async () => {
    if (deleting) return;
    if (!confirm(`删除成就「${a.title}」？这条成就没有关联任务，删除后不可恢复。`)) return;
    setDeleting(true);
    try {
      await api.deleteAchievement(a.id);
      onMutate();
      toast.success("已删除");
    } catch (e) {
      toast.warning(`删除失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setDeleting(false);
    }
  };

  /** 2026-12-03 v3: 一键复制成就陈述 —— 成就库的日常用法就是"拿走这句话"。 */
  const copyCv = async () => {
    try {
      await navigator.clipboard.writeText(a.cv || a.outcome || a.title);
      toast.success("已复制成就陈述");
    } catch {
      toast.warning("复制失败，请手动选中");
    }
  };

  return (
    <li className="px-4 py-3 hover:bg-bg-tertiary/40 transition-colors">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          {/* 标题行：状态点 + 标题 + 状态文字（不只靠颜色） */}
          <div className="flex items-center gap-2 flex-wrap">
            {a.cv_status === "ready" ? (
              <CheckCircle2 size={13} className="text-success flex-shrink-0" aria-label="可输出" />
            ) : a.cv_status === "needs_data" ? (
              <AlertCircle size={13} className="text-warning flex-shrink-0" aria-label="还差数据" />
            ) : (
              <Circle size={13} className="text-fg-muted flex-shrink-0" aria-label="草稿" />
            )}
            <h3 className="font-medium text-fg text-[13.5px] truncate">{a.title}</h3>
            {a.cv_status === "needs_data" && (
              <Link
                href={`/achievements/follow-up?focus=${a.id}`}
                className="text-[11px] px-1.5 py-0.5 rounded border border-warning/30 text-warning hover:bg-warning/10 transition-colors"
                title="补全追问 / 确认 CV 后进入可输出"
              >
                还差数据 · 去补全
              </Link>
            )}
            {a.cv_status === "pending" && (
              <span className="text-[11px] px-1.5 py-0.5 rounded border border-border text-fg-muted">
                草稿
              </span>
            )}
          </div>

          {editing ? (
            <div className="mt-2 space-y-2">
              <textarea
                value={editCv}
                onChange={(e) => setEditCv(e.target.value)}
                rows={3}
                aria-label="编辑成就陈述"
                className="w-full bg-bg border border-border rounded-md px-2.5 py-2 text-[13px] text-fg leading-relaxed focus:outline-none focus:border-accent/50 transition-colors"
              />
              <div className="flex gap-2">
                <button
                  onClick={saveEdit}
                  className="h-7 text-[12px] px-3 rounded-md bg-accent text-[#062018] font-medium hover:bg-accent-hover transition-colors"
                >
                  保存
                </button>
                <button
                  onClick={() => setEditing(false)}
                  className="h-7 text-[12px] px-3 rounded-md border border-border text-fg-secondary hover:text-fg hover:border-border-hover transition-colors"
                >
                  取消
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-1 space-y-0.5">
              {a.cv && <p className="text-[13px] text-fg-secondary leading-relaxed">{a.cv}</p>}
              {a.outcome && a.outcome !== a.cv && (
                <p className="text-[12px] text-fg-muted leading-relaxed">
                  <span className="text-fg-muted/70">结果 · </span>
                  {a.outcome}
                </p>
              )}
              {a.reflection && (
                <p className="text-[12px] text-fg-muted leading-relaxed">
                  <span className="text-fg-muted/70">复盘 · </span>
                  {a.reflection}
                </p>
              )}
            </div>
          )}

          {/* needs_data：差什么 + 确认通道 */}
          {a.cv_status === "needs_data" && (
            <>
              <UnmetReasons reasons={unmetReasons} />
              <div className="mt-2 flex items-center gap-2 flex-wrap">
                <button
                  onClick={confirmCv}
                  disabled={confirming}
                  className="h-6 text-[11.5px] px-2 rounded border border-accent/30 bg-accent/5 text-accent hover:bg-accent/10 transition-colors disabled:opacity-40 flex items-center gap-1"
                  title="确认当前 CV 就是我认可的版本 — 这是 needs_data 进入正式输出的唯一通道"
                >
                  {confirming ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />}
                  {confirming ? "确认中…" : "确认 CV"}
                </button>
                <span className="text-[11px] text-fg-muted">确认后即可进入周报 / CV</span>
              </div>
            </>
          )}
        </div>

        {!editing && (
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              onClick={copyCv}
              className="p-1.5 rounded text-fg-muted hover:text-fg hover:bg-bg-tertiary transition-colors"
              title="复制成就陈述"
              aria-label={`复制成就陈述：${a.title}`}
            >
              <Copy size={13} />
            </button>
            <button
              onClick={startEdit}
              className="p-1.5 rounded text-fg-muted hover:text-fg hover:bg-bg-tertiary transition-colors"
              title="编辑 CV"
            >
              <Edit2 size={13} />
            </button>
            {a.task_id === null ? (
              <button
                onClick={remove}
                disabled={deleting}
                className="p-1.5 rounded text-fg-muted hover:text-danger hover:bg-bg-tertiary transition-colors disabled:opacity-40"
                title="删除（没有关联任务，无法撤销）"
              >
                {deleting ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
              </button>
            ) : (
              <button
                onClick={undo}
                className="p-1.5 rounded text-fg-muted hover:text-danger hover:bg-bg-tertiary transition-colors"
                title="撤销"
              >
                <Undo2 size={13} />
              </button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

// v0.4.1 立: 按时间倒序拉平视图 — 跨项目按 date desc 展示所有成就
// 复用 AchievementCard 渲染 (跟 /cv 视图风格一致, 简单卡片 + 项目 emoji + cv)
function TimelineView({
  items,
  mutate,
  projectsById,
}: {
  items: Achievement[];
  mutate: () => void;
  // 2026-08-11: 传 projects map, 让每条卡的 emoji 跟用户选的一致
  projectsById: Map<string, Project>;
}) {
  // 按日期 desc 排 (新→旧)
  const sorted = useMemo(
    () => [...items].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)),
    [items],
  );

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-bg-secondary divide-y divide-border">
      {sorted.map((a) => (
        <AchievementCard
          key={a.id}
          achievement={a}
          mutate={mutate}
          emoji={(a.project_id && projectsById.get(a.project_id)?.emoji) || null}
        />
      ))}
    </div>
  );
}

// v0.4.1 立: 单条成就卡 — 复用给 timeline 视图 (跟 /cv 卡片风格一致)
function AchievementCard({
  achievement: a,
  mutate,
  emoji,
}: {
  achievement: Achievement;
  mutate: () => void;
  // 2026-08-11: 项目级 emoji (null = 用 hash 兜底), 跟主看板一致
  emoji: string | null;
}) {
  // inline edit cv 状态
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [cvText, setCvText] = useState(a.cv);
  const [saving, setSaving] = useState(false);
  // 2026-11-29 立: needs_data 确认 CV / 无任务成就删除
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const unmetReasons = a.unmet_reasons || [];

  useEffect(() => {
    setCvText(a.cv);
  }, [a.cv]);

  const startEdit = () => {
    setEditing(true);
  };
  const cancelEdit = () => {
    setCvText(a.cv);
    setEditing(false);
  };
  const save = async () => {
    if (cvText === a.cv) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      await api.updateAchievement(a.id, { cv: cvText });
      mutate();
      setEditing(false);
    } catch (e) {
      alert(`保存失败: ${e instanceof Error ? e.message : e}`);
    } finally {
      setSaving(false);
    }
  };

  const undo = async () => {
    if (!confirm(`撤销「${a.title}」的沉淀？任务会恢复到进行中。`)) return;
    try {
      await api.undoAchievement(a.id);
      mutate();
    } catch (e) {
      alert(`撤销失败: ${e instanceof Error ? e.message : e}`);
    }
  };

  // 2026-11-29 立: needs_data → ready 的用户确认通道 (跟按项目视图同一逻辑)
  const confirmCv = async () => {
    if (confirming) return;
    setConfirming(true);
    try {
      const updated = await api.confirmAchievement(a.id);
      mutate();
      if (updated.cv_status === "needs_data" && (updated.unmet_reasons || []).length > 0) {
        toast.warning(`CV 已确认，但还差：${updated.unmet_reasons.join("、")}`);
      } else if (updated.cv_status === "needs_data") {
        toast.warning("CV 已确认，但这条成就仍需要补充数据后才能进入周报/CV");
      } else {
        toast.success("CV 已确认，这条成就可用于周报/CV");
      }
    } catch (e) {
      toast.warning(`确认失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setConfirming(false);
    }
  };

  // 2026-11-29 立: 无关联任务的成就 (task_id=null) 没有"撤销回任务"路径 → 删除
  const remove = async () => {
    if (deleting) return;
    if (!confirm(`删除成就「${a.title}」？这条成就没有关联任务，删除后不可恢复。`)) return;
    setDeleting(true);
    try {
      await api.deleteAchievement(a.id);
      mutate();
      toast.success("已删除");
    } catch (e) {
      toast.warning(`删除失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setDeleting(false);
    }
  };

  // 状态指示器
  const statusBadge = (() => {
    if (a.cv_status === "ready")
      return { icon: CheckCircle2, label: "ready", color: "text-success" };
    if (a.cv_status === "needs_data")
      return { icon: AlertCircle, label: "差数据", color: "text-warning" };
    return { icon: Circle, label: "草稿", color: "text-fg-muted" };
  })();
  const StatusIcon = statusBadge.icon;

  return (
    <div className="px-3 py-3 hover:bg-bg-tertiary/40 transition">
      <div className="flex items-start justify-between gap-2 mb-1.5">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <span className="text-[12px] flex-shrink-0 opacity-70">
            {projectEmoji({ id: a.project_id, emoji: emoji })}
          </span>
          <span className="text-[13px] font-medium text-fg truncate">{a.title}</span>
          <span className={`text-[10.5px] flex items-center gap-0.5 ${statusBadge.color} flex-shrink-0`}>
            <StatusIcon size={10} />
            {statusBadge.label}
          </span>
        </div>
        <span className="text-[10.5px] text-fg-muted flex-shrink-0 font-mono">
          {a.date}
        </span>
      </div>
      <div className="text-[11px] text-fg-muted mb-1.5 truncate">
        {a.project}
      </div>
      {editing ? (
        <div className="space-y-1.5">
          <textarea
            value={cvText}
            onChange={(e) => setCvText(e.target.value)}
            rows={2}
            className="w-full bg-bg border border-accent/40 rounded-md px-2 py-1.5 text-[12.5px] text-fg-secondary focus:outline-none focus:border-accent resize-none"
          />
          <div className="flex items-center gap-1.5">
            <button
              onClick={save}
              disabled={saving}
              className="text-[11px] px-2 py-1 rounded bg-accent/5 text-accent hover:bg-accent/10 disabled:opacity-40"
            >
              {saving ? "保存中..." : "保存"}
            </button>
            <button
              onClick={cancelEdit}
              disabled={saving}
              className="text-[11px] px-2 py-1 rounded text-fg-muted hover:text-fg"
            >
              取消
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-start justify-between gap-2">
          <div className="text-[12.5px] text-fg-secondary leading-relaxed flex-1">
            {a.cv || <span className="italic text-fg-muted/70">(无 cv 文本)</span>}
          </div>
          <div className="flex items-center gap-0.5 flex-shrink-0">
            <button
              onClick={startEdit}
              className="p-1 text-fg-muted hover:text-fg transition"
              title="编辑 CV"
            >
              <Edit2 size={12} />
            </button>
            {a.task_id === null ? (
              <button
                onClick={remove}
                disabled={deleting}
                className="p-1 text-fg-muted hover:text-danger transition disabled:opacity-40"
                title="删除（没有关联任务，无法撤销）"
              >
                {deleting ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
              </button>
            ) : (
              <button
                onClick={undo}
                className="p-1 text-fg-muted hover:text-danger transition"
                title="撤销沉淀"
              >
                <Undo2 size={12} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* needs_data 的"差什么" + 确认 CV 通道 (2026-11-29 立) */}
      {a.cv_status === "needs_data" && (
        <div className="mt-1.5">
          <UnmetReasons reasons={unmetReasons} />
          <button
            onClick={confirmCv}
            disabled={confirming}
            className="mt-1 text-[10.5px] px-2 py-0.5 rounded border border-warning/30 bg-warning/5 text-warning hover:bg-warning/10 transition disabled:opacity-40 flex items-center gap-1"
            title="确认当前 CV 就是我认可的版本 — 这是 needs_data 进入正式输出的唯一通道"
          >
            {confirming ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />}
            {confirming ? "确认中…" : "确认 CV"}
          </button>
        </div>
      )}
    </div>
  );
}
