"use client";

/**
 * /integrations — 接入中心 (2026-08-02 v0.5a.1 立; 2026-11-29 D1 修)
 *
 * 哲学: 让用户**一键**把 cockpit MCP server 注册到 Claude Code / Codex / Cursor /
 *       Trae / Cline / Continue / WorkBuddy, 不用手改 JSON。
 *
 * 两种安装方式 (后端按 type 区分):
 *   - config 文件 (json: Claude Code / Cursor / Trae / Cline / Continue;
 *                  toml: Codex ~/.codex/config.toml)
 *     → 后端读现有 config → 只改 cockpit 那一段 → 写回
 *     → 前端点 [安装] 按钮直接调 POST /api/integrations/install
 *   - command (WorkBuddy)
 *     → 后端不写 config, 返 install_command 让用户复制到 WorkBuddy 对话框
 *
 * 2026-11-29 D1 新增「自检」: POST /api/integrations/check 真起一次 stdio 握手,
 * 确认配置已注册 + 解释器依赖 OK + 工具真的能列出来。之前只有静态"文件里有没有"
 * 判断, 路径写错/解释器缺依赖都会显示"已接入", 用户进 Claude Code 才发现没工具。
 *
 * 状态显示:
 *   - 后端 GET /supported 拿每个 agent 的 is_installed (config 类型读文件判断, command 类型恒 false)
 *   - 操作后本地乐观更新 + 重新 fetch 保证准确
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import {
  ArrowLeft,
  Activity,
  Plug,
  Check,
  Copy,
  Download,
  Terminal,
  FolderOpen,
  RefreshCw,
  ExternalLink,
  Loader2,
} from "lucide-react";
import {
  api,
  type IntegrationAgent,
  type IntegrationCheckResult,
  type IntegrationsResponse,
} from "@/lib/api";
import { useToast } from "@/components/Toast";

export default function IntegrationsPage() {
  const { data, isLoading, mutate } = useSWR<IntegrationsResponse>(
    "/api/integrations/supported",
    () => api.listSupportedIntegrations(),
  );
  const toast = useToast();

  // 2026-11-29 立: Skill 协议状态（MCP 装好之后，agent 还需要知道"什么时候记录"）
  const { data: skill, mutate: mutateSkill } = useSWR(
    "/api/skills/cockpit-capture",
    () => api.getCockpitSkill(),
  );
  const [skillBusy, setSkillBusy] = useState<string | null>(null);

  // 操作中的 agent_id (防双击)
  const [busyId, setBusyId] = useState<string | null>(null);
  // 复制的 command 内容 (用于"已复制"反馈)
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  // 自检中的 agent_id + 自检结果缓存 (按 agent 分开存)
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [checkResults, setCheckResults] = useState<
    Record<string, IntegrationCheckResult>
  >({});

  // 复制到剪贴板 + 1.5s 反馈
  const handleCopy = useCallback(async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success("已复制到剪贴板");
      setTimeout(() => setCopiedKey(null), 1500);
    } catch (e) {
      toast.info("复制失败,请手动选择文本");
      console.error(e);
    }
  }, [toast]);

  // 一键安装 (写 config 的类型: json / toml)
  const handleInstall = useCallback(async (agent: IntegrationAgent) => {
    // command 类型 (WorkBuddy) 不写文件, 走复制命令
    if (agent.type === "command") return;
    setBusyId(agent.id);
    try {
      const res = await api.installIntegration(agent.id);
      toast.success(`${agent.name} 已接入 ✨ · ${res.post_install}`);
      // 配置变了, 旧的自检结果作废
      setCheckResults((prev) => {
        const next = { ...prev };
        delete next[agent.id];
        return next;
      });
      await mutate();
    } catch (e: any) {
      toast.info(`安装失败: ${e?.message ?? "未知错误"}`);
    } finally {
      setBusyId(null);
    }
  }, [mutate, toast]);

  // 卸载 (写 config 的类型)
  const handleUninstall = useCallback(async (agent: IntegrationAgent) => {
    if (agent.type === "command") return;
    if (!confirm(`确认从 ${agent.name} 卸载 cockpit MCP?`)) return;
    setBusyId(agent.id);
    try {
      const res = await api.uninstallIntegration(agent.id);
      toast.success(
        res.removed
          ? `${agent.name} 已卸载`
          : `${agent.name} 原本就没接入,无需操作`,
      );
      setCheckResults((prev) => {
        const next = { ...prev };
        delete next[agent.id];
        return next;
      });
      await mutate();
    } catch (e: any) {
      toast.info(`卸载失败: ${e?.message ?? "未知错误"}`);
    } finally {
      setBusyId(null);
    }
  }, [mutate, toast]);

  // 自检: 调后端真起一次 stdio 握手, 结果存到该 agent 下
  // (每个 agent 独立, 不覆盖别家的自检结论)
  const installSkill = useCallback(
    async (target: string) => {
      setSkillBusy(target);
      try {
        const res = await api.installCockpitSkill(target);
        toast.success(res.detail);
        await mutateSkill();
      } catch (e) {
        toast.warning(`安装 Skill 失败: ${e instanceof Error ? e.message : e}`);
      } finally {
        setSkillBusy(null);
      }
    },
    [mutateSkill, toast],
  );

  const handleCheck = useCallback(async (agent: IntegrationAgent) => {
    setCheckingId(agent.id);
    try {
      const res = await api.checkIntegration(agent.id);
      setCheckResults((prev) => ({ ...prev, [agent.id]: res }));
      if (res.server_ok && res.interpreter_ok) {
        toast.success(`${agent.name} 自检通过 · ${res.tools.length} 个工具`);
      } else {
        toast.info(`${agent.name} 自检有问题, 看卡片里的小字详情`);
      }
    } catch (e: any) {
      toast.info(`自检失败: ${e?.message ?? "未知错误"}`);
    } finally {
      setCheckingId(null);
    }
  }, [toast]);

  // 安装: 复制 install_command (command 类型 — WorkBuddy)
  const handleCopyCommand = useCallback((agent: IntegrationAgent) => {
    if (agent.type !== "command" || !agent.install_command) return;
    handleCopy(agent.install_command, `cmd-${agent.id}`);
  }, [handleCopy]);

  // 复制手动配置 (command 类型的 manual_command 包含完整步骤)
  const handleCopyManual = useCallback((agent: IntegrationAgent) => {
    if (agent.type !== "command" || !agent.manual_command) return;
    handleCopy(agent.manual_command, `manual-${agent.id}`);
  }, [handleCopy]);

  // 复制 config 路径 (json 类型 — 给高级用户自己查看/编辑)
  const handleCopyPath = useCallback((agent: IntegrationAgent) => {
    if (!agent.current_os_path) return;
    handleCopy(agent.current_os_path, `path-${agent.id}`);
  }, [handleCopy]);

  return (
    <div className="min-h-screen bg-bg text-fg">
      {/* 顶栏 */}
      <div className="border-b border-glass-border/30 bg-bg-secondary/40 sticky top-0 z-10 backdrop-blur-glass">
        <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="text-fg-secondary hover:text-fg transition p-1.5 rounded hover:bg-bg-tertiary"
              title="回主页"
            >
              <ArrowLeft size={16} />
            </Link>
            <div>
              <h1 className="text-[18px] font-semibold tracking-tight flex items-center gap-2">
                <Plug size={16} className="text-accent" />
                集成中心
              </h1>
              <p className="text-[12px] text-fg-muted mt-0.5">
                一键把 cockpit MCP 注册到 Claude Code / Codex / Cursor / 其他 agent
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 text-[12px] text-fg-muted">
            {data && (
              <>
                <span className="hidden sm:flex items-center gap-1.5">
                  <FolderOpen size={11} />
                  <code className="font-mono text-[11px] text-fg-secondary">
                    {data.cockpit_path}
                  </code>
                </span>
                <span className="px-2 py-0.5 rounded-full bg-bg-tertiary text-fg-secondary font-medium">
                  {data.current_os}
                </span>
                <button
                  onClick={() => mutate()}
                  className="p-1.5 rounded hover:bg-bg-tertiary text-fg-muted hover:text-fg transition"
                  title="刷新状态"
                >
                  <RefreshCw size={12} />
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* 主内容 */}
      <div className="max-w-5xl mx-auto px-6 py-8">
        {isLoading && (
          <div className="text-center py-12 text-fg-muted flex items-center justify-center gap-2">
            <Loader2 size={14} className="animate-spin" />
            加载中...
          </div>
        )}

        {data && (
          <>
            {/* 总览条 */}
            <div className="mb-6 p-4 glass rounded-glass flex items-center justify-between">
              <div className="text-[13px] text-fg-secondary">
                已接入{" "}
                <strong className="text-accent font-semibold tabular-nums">
                  {data.agents.filter((a) => a.is_installed).length}
                </strong>{" "}
                / {data.agents.length} 个 agent
              </div>
              <div className="text-[11px] text-fg-muted">
                不用 JSON · 不破坏现有 config · 只改 mcpServers.cockpit 段
              </div>
            </div>

            {/* Skill 协议 — 光装 MCP 不够，agent 还需要知道"什么时候该记" */}
            {skill && (
              <div className="mb-6 p-4 glass rounded-glass">
                <div className="flex items-start justify-between gap-4 flex-wrap">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-fg flex items-center gap-1.5">
                      <Activity size={13} className="text-accent" />
                      记录协议 Skill（推荐）
                    </div>
                    <p className="text-[11.5px] text-fg-muted mt-1 leading-relaxed">
                      装 MCP 只是给 agent 工具；装 Skill 才让它知道<strong className="text-fg-secondary">什么时候该记</strong>
                      （会话收尾主动提议、记住「候选不等于入库」、不许编数字）。
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {skill.targets.map((t) => (
                      <button
                        key={t.target}
                        onClick={() => installSkill(t.target)}
                        disabled={skillBusy === t.target}
                        className={`text-[11.5px] px-2.5 py-1.5 rounded-md border transition flex items-center gap-1.5 ${
                          t.installed
                            ? "bg-success/5 text-success border-success/30"
                            : "bg-accent/5 text-accent border-accent/30 hover:bg-accent/10"
                        } disabled:opacity-50`}
                        title={t.path}
                      >
                        {skillBusy === t.target ? (
                          <Loader2 size={11} className="animate-spin" />
                        ) : t.installed ? (
                          <Check size={11} />
                        ) : (
                          <Download size={11} />
                        )}
                        {t.label}
                        {t.installed ? " 已装" : " 安装 Skill"}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* 7 张卡片 (Claude Code / Codex / Cursor / ...) */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {data.agents.map((agent) => (
                <IntegrationCard
                  key={agent.id}
                  agent={agent}
                  busy={busyId === agent.id}
                  checking={checkingId === agent.id}
                  checkResult={checkResults[agent.id] ?? null}
                  copiedKey={copiedKey}
                  onInstall={() => handleInstall(agent)}
                  onUninstall={() => handleUninstall(agent)}
                  onCheck={() => handleCheck(agent)}
                  onCopyCommand={() => handleCopyCommand(agent)}
                  onCopyManual={() => handleCopyManual(agent)}
                  onCopyPath={() => handleCopyPath(agent)}
                />
              ))}
            </div>

            {/* 底部说明 */}
            <div className="mt-10 p-5 glass rounded-glass text-[12px] text-fg-muted space-y-2">
              <div className="text-fg-secondary font-medium text-[13px]">
                设计说明
              </div>
              <ul className="space-y-1.5 pl-1">
                <li className="flex gap-2">
                  <span className="text-accent">·</span>
                  <span>
                    <strong className="text-fg-secondary">json 类型</strong>:
                    后端读现有配置文件 → 只改
                    <code className="mx-1 px-1.5 py-0.5 rounded bg-bg-tertiary text-[11px] font-mono">
                      mcpServers.cockpit
                    </code>
                    段 → 写回(临时文件 + rename, 不会半写状态)。其他 server 全部保留。
                    Claude Code 的真实用户级配置是
                    <code className="mx-1 px-1.5 py-0.5 rounded bg-bg-tertiary text-[11px] font-mono">
                      ~/.claude.json
                    </code>
                    (不是 ~/.claude/mcp.json)。
                  </span>
                </li>
                <li className="flex gap-2">
                  <span className="text-accent">·</span>
                  <span>
                    <strong className="text-fg-secondary">toml 类型</strong>:
                    Codex 用户级配置是
                    <code className="mx-1 px-1.5 py-0.5 rounded bg-bg-tertiary text-[11px] font-mono">
                      ~/.codex/config.toml
                    </code>
                    , 后端只替换/追加
                    <code className="mx-1 px-1.5 py-0.5 rounded bg-bg-tertiary text-[11px] font-mono">
                      [mcp_servers.cockpit]
                    </code>
                    这一段, 你已有的 [projects.*] / model 等内容一字不动。装完重启 Codex 生效。
                  </span>
                </li>
                <li className="flex gap-2">
                  <span className="text-accent">·</span>
                  <span>
                    <strong className="text-fg-secondary">自检</strong>:
                    每张卡片上的「自检」会真起一次 stdio 握手 —— 配置是否存在 /
                    是否已注册 / 解释器能否 import mcp / 工具是否真的列得出来。
                    安装写入的是绝对解释器路径 (不是裸 python), 避免公司电脑上
                    python 缺 mcp/sqlalchemy 依赖导致 server 起不来。
                  </span>
                </li>
                <li className="flex gap-2">
                  <span className="text-accent">·</span>
                  <span>
                    <strong className="text-fg-secondary">command 类型</strong>:
                    WorkBuddy 不写 JSON,走对话命令安装(WorkBuddy 体验最好的一部分)。
                    点 [复制安装命令] 把
                    <code className="mx-1 px-1.5 py-0.5 rounded bg-bg-tertiary text-[11px] font-mono">
                      workbuddy mcp install cockpit
                    </code>
                    粘到 WorkBuddy 对话框。
                  </span>
                </li>
                <li className="flex gap-2">
                  <span className="text-accent">·</span>
                  <span>
                    <strong className="text-fg-secondary">Trae 特殊</strong>:
                    Trae 不支持 user-level,只在项目根目录写
                    <code className="mx-1 px-1.5 py-0.5 rounded bg-bg-tertiary text-[11px] font-mono">
                      .trae/mcp.json
                    </code>
                    。所以你必须在 cockpit 项目目录跑这一页,才能装到 Trae。
                  </span>
                </li>
                <li className="flex gap-2">
                  <span className="text-accent">·</span>
                  <span>
                    想看 5 个 MCP 工具的清单?读
                    <Link href="/" className="ml-1 text-accent hover:underline">
                      SKILL.md
                    </Link>
                    或在 Claude Code / Cursor 输入 "列 cockpit 项目" 测试接入。
                  </span>
                </li>
              </ul>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// 单个 agent 卡片
// ============================================================================

function IntegrationCard({
  agent,
  busy,
  checking,
  checkResult,
  copiedKey,
  onInstall,
  onUninstall,
  onCheck,
  onCopyCommand,
  onCopyManual,
  onCopyPath,
}: {
  agent: IntegrationAgent;
  busy: boolean;
  checking: boolean;
  checkResult: IntegrationCheckResult | null;
  copiedKey: string | null;
  onInstall: () => void;
  onUninstall: () => void;
  onCheck: () => void;
  onCopyCommand: () => void;
  onCopyManual: () => void;
  onCopyPath: () => void;
}) {
  // api.ts 的 IntegrationAgent.type 只声明了 "json" | "command" (本次不允许改 api.ts),
  // 后端 D1 新增的 "toml" (Codex) 需要在页面侧运行时识别 → 先收窄成 string 再比较。
  const isToml = (agent.type as string) === "toml";
  // 写配置文件的类型: json / toml 的操作方式一致 (安装/卸载/复制路径)
  const isConfig = agent.type === "json" || isToml;
  const isInstalled = agent.is_installed;

  return (
    <div
      className={`p-4 rounded-lg border transition ${
        isInstalled
          ? "border-accent/40 bg-accent/5"
          : "border-glass-border/30 bg-bg-secondary/30 hover:border-accent/40"
      }`}
    >
      {/* 头部: 名字 + 状态 badge */}
      <div className="flex items-start justify-between gap-3 mb-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-[14px] font-semibold text-fg">
              {agent.name}
            </h3>
            {agent.scope && (
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                  agent.scope === "user"
                    ? "bg-bg-tertiary text-fg-secondary"
                    : "bg-warning/5 text-warning"
                }`}
                title={agent.scope === "user" ? "全机器生效" : "只在当前项目生效"}
              >
                {agent.scope === "user" ? "全局" : "项目级"}
              </span>
            )}
          </div>
          <p className="text-[11px] text-fg-muted mt-0.5">
            {isToml
              ? "TOML 配置文件"
              : isConfig
                ? "JSON 配置文件"
                : "对话命令安装"}
          </p>
        </div>

        <StatusBadge
          installed={isInstalled}
          type={agent.type === "command" ? "command" : "json"}
        />
      </div>

      {/* 描述 */}
      <p className="text-[12px] text-fg-secondary mb-3 leading-relaxed">
        {agent.note}
      </p>

      {/* config 类型 (json / toml): 当前 OS 路径 */}
      {isConfig && agent.current_os_path && (
        <div className="mb-3 flex items-center gap-1.5 group">
          <FolderOpen size={11} className="text-fg-muted flex-shrink-0" />
          <code className="font-mono text-[10.5px] text-fg-muted truncate flex-1 min-w-0">
            {agent.current_os_path}
          </code>
          <button
            onClick={onCopyPath}
            className="opacity-0 group-hover:opacity-100 transition p-1 rounded hover:bg-bg-tertiary text-fg-muted hover:text-fg"
            title="复制路径"
          >
            {copiedKey === `path-${agent.id}` ? (
              <Check size={10} className="text-success" />
            ) : (
              <Copy size={10} />
            )}
          </button>
        </div>
      )}

      {/* command 类型: install_command */}
      {!isConfig && agent.install_command && (
        <div className="mb-3 p-2 rounded bg-bg-tertiary/50 border border-border">
          <div className="flex items-center gap-1.5 mb-1 text-[10px] text-fg-muted">
            <Terminal size={10} />
            <span>在 WorkBuddy 对话框输入:</span>
          </div>
          <code className="font-mono text-[11.5px] text-fg block break-all">
            {agent.install_command}
          </code>
        </div>
      )}

      {/* 操作按钮区 */}
      <div className="flex items-center gap-2 mb-2">
        {isConfig ? (
          <>
            {isInstalled ? (
              <button
                onClick={onUninstall}
                disabled={busy}
                className="flex-1 text-[12px] font-medium px-3 py-1.5 rounded
                  border border-border bg-bg-secondary hover:bg-bg-tertiary
                  text-fg-secondary hover:text-fg transition
                  disabled:opacity-50 disabled:cursor-not-allowed
                  flex items-center justify-center gap-1.5"
              >
                {busy ? (
                  <Loader2 size={11} className="animate-spin" />
                ) : (
                  <Download size={11} />
                )}
                卸载
              </button>
            ) : (
              <button
                onClick={onInstall}
                disabled={busy}
                className="flex-1 text-[12px] font-medium px-3 py-1.5 rounded
                  bg-accent text-bg hover:bg-accent/90 transition
                  disabled:opacity-50 disabled:cursor-not-allowed
                  flex items-center justify-center gap-1.5"
              >
                {busy ? (
                  <Loader2 size={11} className="animate-spin" />
                ) : (
                  <Download size={11} />
                )}
                一键安装
              </button>
            )}
          </>
        ) : (
          <>
            <button
              onClick={onCopyCommand}
              className="flex-1 text-[12px] font-medium px-3 py-1.5 rounded
                bg-accent text-bg hover:bg-accent/90 transition
                flex items-center justify-center gap-1.5"
            >
              {copiedKey === `cmd-${agent.id}` ? (
                <>
                  <Check size={11} />
                  已复制
                </>
              ) : (
                <>
                  <Copy size={11} />
                  复制安装命令
                </>
              )}
            </button>
            <button
              onClick={onCopyManual}
              className="text-[12px] font-medium px-2.5 py-1.5 rounded
                border border-border bg-bg-secondary hover:bg-bg-tertiary
                text-fg-secondary hover:text-fg transition flex items-center gap-1"
              title="复制完整步骤(包含手动配置)"
            >
              {copiedKey === `manual-${agent.id}` ? (
                <Check size={11} className="text-success" />
              ) : (
                <Copy size={11} />
              )}
              详细
            </button>
          </>
        )}
        {/* 自检: 真起一次 stdio 握手, 验证这套接入到底能不能用 */}
        <button
          onClick={onCheck}
          disabled={checking}
          className="text-[12px] font-medium px-2.5 py-1.5 rounded
            border border-border bg-bg-secondary hover:bg-bg-tertiary
            text-fg-secondary hover:text-fg transition flex items-center gap-1
            disabled:opacity-50 disabled:cursor-not-allowed flex-shrink-0"
          title="真起一次 MCP stdio 握手: 检查配置/解释器/工具是否可用"
        >
          {checking ? (
            <Loader2 size={11} className="animate-spin" />
          ) : (
            <Activity size={11} />
          )}
          {checking ? "自检中" : "自检"}
        </button>
      </div>

      {/* 自检结果 (小字): 配置存在 / 已注册 / 解释器 OK / server OK / 工具 */}
      {checkResult && <CheckResultBlock result={checkResult} />}

      {/* post_install 提示 + docs link */}
      <div className="pt-2 border-t border-border/50 flex items-center justify-between gap-2">
        <span className="text-[10.5px] text-fg-muted leading-relaxed flex-1">
          安装后: {agent.post_install}
        </span>
        {agent.docs_url && (
          <a
            href={agent.docs_url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-fg-muted hover:text-accent transition flex-shrink-0"
            title="官方文档"
          >
            <ExternalLink size={10} />
          </a>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// 自检结果 (小字展示, 不打断卡片布局)
//
// 展示 5 项: 配置是否存在 / 是否已注册 / 解释器 OK / server OK / 工具数量+名字。
// 任何一项失败就把后端 detail 原样显示出来 —— 失败原因比"失败"两个字有用。
// ============================================================================

function CheckResultBlock({ result }: { result: IntegrationCheckResult }) {
  // command 类型 (WorkBuddy) 本来就不写配置, "配置/已注册"两项显示 — 不算失败
  const isConfigBased = !!result.config_path;
  const healthy =
    result.interpreter_ok &&
    result.server_ok &&
    (!isConfigBased || (result.config_exists && result.registered));

  const items: Array<{ label: string; ok: boolean | null }> = [
    { label: "配置", ok: isConfigBased ? result.config_exists : null },
    { label: "已注册", ok: result.registered },
    { label: "解释器", ok: result.interpreter_ok },
    { label: "server", ok: result.server_ok },
  ];

  return (
    <div
      className={`mb-2 rounded border px-2 py-1.5 ${
        healthy
          ? "border-success/30 bg-success/5"
          : "border-warning/30 bg-warning/5"
      }`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px]">
        {items.map((item) => (
          <span
            key={item.label}
            className={
              item.ok === null
                ? "text-fg-muted"
                : item.ok
                  ? "text-success"
                  : "text-warning"
            }
          >
            {item.label} {item.ok === null ? "—" : item.ok ? "✓" : "✗"}
          </span>
        ))}
        <span className={result.server_ok ? "text-success" : "text-warning"}>
          {result.tools.length} 个工具
        </span>
      </div>
      {result.server_ok && result.tools.length > 0 && (
        <div
          className="text-[10px] text-fg-muted mt-0.5 break-words"
          title={result.tools.join(", ")}
        >
          {result.tools.join(" · ")}
        </div>
      )}
      <div
        className="text-[10px] text-fg-muted mt-0.5 truncate"
        title={result.interpreter}
      >
        解释器: <code className="font-mono">{result.interpreter}</code>
      </div>
      {!healthy && result.detail && (
        <div className="text-[10px] text-warning mt-1 leading-relaxed break-words">
          {result.detail}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 状态徽章
// ============================================================================

function StatusBadge({
  installed,
  type,
}: {
  installed: boolean;
  type: "json" | "command";
}) {
  if (installed) {
    return (
      <span className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-success/15 text-success border border-success/30 flex items-center gap-1 flex-shrink-0">
        <Check size={9} strokeWidth={3} />
        已接入
      </span>
    );
  }
  if (type === "command") {
    return (
      <span className="text-[10px] px-2 py-0.5 rounded-full font-medium bg-bg-tertiary text-fg-muted border border-border flex-shrink-0">
        待手动安装
      </span>
    );
  }
  return (
    <span className="text-[10px] px-2 py-0.5 rounded-full font-medium bg-fg-muted/10 text-fg-muted border border-border flex-shrink-0">
      未接入
    </span>
  );
}
