"use client";

import Link from "next/link";
import {
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Wrench,
  Trash2,
  Save,
  Eye,
  EyeOff,
  ChevronDown,
} from "lucide-react";
import useSWR from "swr";
import { api, type BackupPreview, type ChatMessage } from "@/lib/api";
import { useState, useEffect } from "react";
import { DataState } from "@/components/DataState";
import { TopNav } from "@/components/TopNav";

type Backend = "anthropic" | "deepseek" | "minimax" | "openai" | "custom";

interface LLMSettingsPublic {
  backend: Backend;
  model: string;
  api_key_masked: string | null;
  base_url: string | null;
  has_key: boolean;
  source: string;
}

interface LLMSettingsResponse {
  db_config: LLMSettingsPublic | null;
  env_config: LLMSettingsPublic;
  active_source: string;
  available: boolean;
  active_backend: string | null;
  active_model: string | null;
}

const BACKEND_LABELS: Record<Backend, { name: string; desc: string; needsKey: boolean; needsBaseUrl: boolean; docUrl?: string }> = {
  anthropic: {
    name: "Anthropic Claude",
    desc: "推荐，tool calling 强，中文好",
    needsKey: true,
    needsBaseUrl: false,
    docUrl: "https://console.anthropic.com/",
  },
  deepseek: {
    name: "DeepSeek",
    desc: "国内用户多，便宜，V4-Flash/Pro 强推理 + 1M 上下文",
    needsKey: true,
    needsBaseUrl: true,
    docUrl: "https://platform.deepseek.com/api_keys",
  },
  minimax: {
    name: "MiniMax",
    desc: "国内用户多，M3 中文强 + 1M 上下文；需 MiniMax key",
    needsKey: true,
    needsBaseUrl: true,
    docUrl: "https://platform.minimaxi.com/",
  },
  openai: {
    name: "OpenAI 兼容",
    desc: "OpenAI 官方 / Moonshot / 阿里云百炼 / 自定义",
    needsKey: true,
    needsBaseUrl: true,
  },
  custom: {
    name: "自定义",
    desc: "任意 OpenAI 兼容 endpoint（要 key + URL）",
    needsKey: true,
    needsBaseUrl: true,
  },
};

const DEFAULT_BASE_URLS: Record<Backend, string> = {
  anthropic: "https://api.anthropic.com",
  deepseek: "https://api.deepseek.com/v1",
  minimax: "https://api.minimaxi.com/v1",
  openai: "https://api.openai.com/v1",
  custom: "",
};

// UI 上展示的后端（精简版：DeepSeek / MiniMax / 自定义；anthropic / openai 后端保留在后端 enum 以兼容老配置，但不展示在 UI）
const VISIBLE_BACKENDS: Backend[] = ["deepseek", "minimax", "custom"];

const PRESETS: Record<Backend, string[]> = {
  anthropic: ["claude-sonnet-4-5", "claude-opus-4-5", "claude-3-5-haiku-20241022"],
  deepseek: [
    // DeepSeek 官方 OpenAI 兼容 API (https://api.deepseek.com/v1) 用的模型名
    // 注：旧名 deepseek-chat / deepseek-reasoner 在 2026-07-24 停用，请切到 V4
    "deepseek-v4-flash",  // 2026-04 快速模式：284B / 13B 激活 / 1M 上下文
    "deepseek-v4-pro",    // 2026-04 专家模式：1.6T / 49B 激活 / 1M 上下文
  ],
  minimax: [
    // MiniMax 官方 OpenAI 兼容 API (https://api.minimaxi.com/v1) 用的模型名
    "MiniMax-M3",     // 2026-06 旗舰：1M 上下文 / Coding & Agent / 原生多模态
    "MiniMax-M2.7",   // 2026-04 开源：自我进化 + 可视化交互
    "MiniMax-M2",     // 2025-10 开源：230B MoE / 编码 & Agent 强
  ],
  openai: ["gpt-4o", "gpt-4o-mini", "gpt-4-turbo", "moonshot-v1-128k"],
  custom: [],
};

export default function SettingsPage() {
  const { data: health, error: healthError, isLoading: healthLoading, mutate: refreshHealth } = useSWR("/api/health", () => api.health());
  const { data: settings, error: settingsError, isLoading: settingsLoading, mutate: refreshSettings } = useSWR<LLMSettingsResponse>(
    "/api/settings/llm",
    () => api.getLLMSettings()
  );

  if (healthLoading || settingsLoading || healthError || settingsError) {
    return <DataState loading={healthLoading || settingsLoading} error={healthError || settingsError} onRetry={() => { refreshHealth(); refreshSettings(); }} />;
  }

  return (
    <div className="min-h-screen bg-bg text-fg">
      <TopNav active="settings" />
      <div className="mx-auto max-w-[1000px] px-4 sm:px-6 py-8">
        <header className="mb-7">
          <h1 className="text-[20px] font-semibold tracking-tight">设置</h1>
          <p className="mt-1 text-[12.5px] text-fg-muted">
            模型、数据与接入 · 全部只存在这台机器上
          </p>
        </header>

        <div className="grid grid-cols-1 gap-8 md:grid-cols-[148px_1fr]">
          {/* 分区导航：设置页是"查配置"的地方，左侧锚点比长滚动好找 */}
          <nav aria-label="设置分区" className="hidden md:block">
            <div className="sticky top-20 space-y-0.5">
              {([
                { id: "model", label: "模型" },
                { id: "data", label: "数据与备份" },
                { id: "access", label: "本地接入" },
              ] as const).map((item) => (
                <a
                  key={item.id}
                  href={`#${item.id}`}
                  className="block px-2.5 py-1.5 rounded-md text-[12.5px] text-fg-secondary hover:text-fg hover:bg-bg-tertiary transition-colors"
                >
                  {item.label}
                </a>
              ))}
            </div>
          </nav>

          <div className="min-w-0 space-y-6">
            {/* 模型 */}
            <section id="model" className="scroll-mt-20 space-y-4">
              {/* 后端状态 — 一行就够，不占一个卡片 */}
              <div className="flex items-center gap-2 text-[12.5px]">
                {health ? (
                  <>
                    <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden />
                    <span className="text-fg-secondary">
                      本地服务已连接 · {health.name} v{health.version}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="h-1.5 w-1.5 rounded-full bg-warning" aria-hidden />
                    <span className="text-warning">连接中…</span>
                  </>
                )}
              </div>

              {health?.data_recovery &&
                (health.data_recovery.kind === "conflict" ||
                  health.data_recovery.kind === "failed") && (
                  <div className="rounded-md border border-warning/40 bg-warning/5 p-3 text-[12.5px] text-warning">
                    <p>{health.data_recovery.message}</p>
                    <p className="mt-1 text-[11.5px] text-fg-muted">当前库：{health.data_recovery.target}</p>
                    <p className="text-[11.5px] text-fg-muted">历史副本：{health.data_recovery.misplaced}</p>
                    <p className="mt-2 text-[11.5px]">恢复完成前已暂停写入，请先备份并选择主库。</p>
                  </div>
                )}

              <LLMConfigForm settings={settings} onSaved={refreshSettings} />

              {settings && settings.env_config && (
                <EnvConfigDisplay env={settings.env_config} activeSource={settings.active_source} />
              )}
            </section>

            {/* 数据与备份 */}
            <section id="data" className="scroll-mt-20 space-y-4">
              <DataAndBackup />

              <div className="rounded-glass border border-border bg-bg-secondary p-5">
                <h2 className="text-[13px] font-semibold text-fg mb-2.5">数据存放</h2>
                <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-1.5 text-[12.5px]">
                  <dt className="text-fg-muted">目录</dt>
                  <dd className="text-fg-secondary font-mono">~/.cockpit/</dd>
                  <dt className="text-fg-muted">数据库</dt>
                  <dd className="text-fg-secondary font-mono">cockpit.db (SQLite)</dd>
                  <dt className="text-fg-muted">配置</dt>
                  <dd className="text-fg-secondary">settings 表（key-value）</dd>
                  <dt className="text-fg-muted">导出包</dt>
                  <dd className="text-fg-secondary">不含 API Key 或其他 settings 配置</dd>
                </dl>
              </div>
            </section>

            {/* 本地接入 */}
            <section id="access" className="scroll-mt-20">
              <div className="rounded-glass border border-border bg-bg-secondary p-5">
                <h2 className="text-[13px] font-semibold text-fg">本地接入</h2>
                <p className="mt-1.5 text-[12.5px] text-fg-muted leading-relaxed">
                  可选地把 Cockpit 接到你已经在用的工具（Codex / Claude Code / MCP）。不接入不影响日常使用。
                </p>
                <Link
                  href="/integrations"
                  className="mt-3 inline-flex h-8 items-center px-3 rounded-md border border-border text-[12.5px] text-fg-secondary hover:text-fg hover:border-border-hover transition-colors"
                >
                  管理本地接入
                  <span aria-hidden className="ml-1.5">→</span>
                </Link>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}

function DataAndBackup() {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [busy, setBusy] = useState<"export" | "preview" | "import" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const hasConflicts = Boolean(preview && Object.values(preview.conflicts).some((ids) => ids.length));

  const exportData = async () => {
    setBusy("export"); setMessage(null);
    try {
      const blob = await api.exportBackup();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = "cockpit-career-memory.zip"; link.click();
      URL.revokeObjectURL(url);
      setMessage("已下载本地数据包。设置与 API Key 不包含在内。");
    } catch (error) { setMessage(error instanceof Error ? error.message : "导出失败"); }
    finally { setBusy(null); }
  };
  const selectFile = async (selected: File | null) => {
    setFile(selected); setPreview(null); setMessage(null);
    if (!selected) return;
    setBusy("preview");
    try { setPreview(await api.previewBackup(selected)); }
    catch (error) { setMessage(error instanceof Error ? error.message : "无法预览该文件"); }
    finally { setBusy(null); }
  };
  const importData = async () => {
    if (!file || !preview || hasConflicts) return;
    setBusy("import"); setMessage(null);
    try {
      const result = await api.importBackup(file, true);
      setMessage(`导入完成；导入前备份已保存到 ${result.backup_path}`);
      setFile(null); setPreview(null);
    } catch (error) { setMessage(error instanceof Error ? error.message : "导入失败；原有数据未被覆盖。"); }
    finally { setBusy(null); }
  };

  return <section className="rounded-glass border border-border bg-bg-secondary p-5">
    <h2 className="text-[13px] font-semibold text-fg mb-2">数据与备份</h2>
    <p className="text-xs text-fg-muted mb-3">导入只接受 Cockpit 本地数据包；先预览，再明确确认。遇到相同 ID 不会合并或覆盖。</p>
    <div className="flex flex-wrap gap-2 items-center">
      <button onClick={exportData} disabled={busy !== null} className="h-8 text-[12.5px] px-3 rounded-md bg-bg border border-border text-fg hover:border-border-hover disabled:opacity-50 transition-colors">{busy === "export" ? "导出中…" : "导出本地数据"}</button>
      <label className="h-8 text-[12.5px] px-3 rounded-md bg-bg border border-border text-fg hover:border-border-hover cursor-pointer inline-flex items-center transition-colors">
        选择导入文件
        <input className="sr-only" type="file" accept="application/zip,.zip" onChange={(event) => void selectFile(event.target.files?.[0] || null)} />
      </label>
      {file && <span className="text-xs text-fg-muted">{file.name}{busy === "preview" ? "（预览中…）" : ""}</span>}
    </div>
    {preview && <div className="mt-3 text-xs text-fg-secondary space-y-2">
      <p>将处理：{Object.entries(preview.counts).map(([name, count]) => `${name} ${count}`).join(" · ")}</p>
      {hasConflicts ? <p className="text-warning">发现 ID 冲突：{Object.entries(preview.conflicts).filter(([, ids]) => ids.length).map(([name, ids]) => `${name} (${ids.length})`).join("、")}。请使用空数据库或不同数据包；不会覆盖原数据。</p> : <button onClick={importData} disabled={busy !== null} className="h-8 text-[12.5px] px-3 rounded-md bg-danger text-white font-medium disabled:opacity-50 transition-colors">{busy === "import" ? "导入中…" : "确认导入并创建备份"}</button>}
    </div>}
    {message && <p className="mt-3 text-xs text-fg-muted break-all">{message}</p>}
  </section>;
}

function LLMConfigForm({
  settings,
  onSaved,
}: {
  settings: LLMSettingsResponse | undefined;
  onSaved: () => void;
}) {
  // 编辑状态：DB 配置优先，没有则用 env，再没有则用默认
  const initialSource: LLMSettingsPublic | undefined = settings?.db_config || settings?.env_config;
  // 兼容老 DB 配置（DB 里如果存了 anthropic / openai，UI 强制 fallback 到第一个可见后端）
  const initialBackend: Backend = (() => {
    const b = (initialSource?.backend as Backend) ?? VISIBLE_BACKENDS[0];
    return VISIBLE_BACKENDS.includes(b) ? b : VISIBLE_BACKENDS[0];
  })();
  const [backend, setBackend] = useState<Backend>(initialBackend);
  const [model, setModel] = useState(
    initialSource?.model ?? PRESETS[initialBackend][0] ?? ""
  );
  const [apiKey, setApiKey] = useState("");  // 留空 = 保留
  const [baseUrl, setBaseUrl] = useState(
    initialSource?.base_url || DEFAULT_BASE_URLS[initialBackend]
  );
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  // 当 settings 加载完，更新表单（只在首次）
  useEffect(() => {
    if (settings) {
      const src = settings.db_config || settings.env_config;
      if (src) {
        // 兼容老 DB 配置：DB 里如果存了 anthropic / openai，UI 不展示但表单也不能用那个 backend
        const newBackend: Backend = (VISIBLE_BACKENDS as string[]).includes(src.backend)
          ? (src.backend as Backend)
          : initialBackend;
        setBackend(newBackend);
        setModel(src.model);
        setBaseUrl(src.base_url || DEFAULT_BASE_URLS[newBackend]);
      }
    }
  }, [settings]);

  const meta = BACKEND_LABELS[backend];
  const presets = PRESETS[backend];

  // 切换后端时，重置 base_url / model
  const onBackendChange = (newBackend: Backend) => {
    setBackend(newBackend);
    setBaseUrl(DEFAULT_BASE_URLS[newBackend]);
    // 模型重置为该后端的第一个预设
    if (PRESETS[newBackend].length > 0 && !PRESETS[newBackend].includes(model)) {
      setModel(PRESETS[newBackend][0]);
    }
    setFeedback(null);
  };

  const test = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const r = await api.testLLM({
        backend,
        model,
        api_key: apiKey || undefined,
        base_url: baseUrl || undefined,
      });
      if (r.ok) {
        setFeedback({ type: "ok", msg: `✓ ${r.backend} (${r.model}) 连接成功` });
      } else {
        setFeedback({ type: "err", msg: `✗ ${r.error || "连接失败"}` });
      }
    } catch (e) {
      setFeedback({ type: "err", msg: `✗ ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      await api.saveLLM({
        backend,
        model,
        api_key: apiKey || undefined,
        base_url: baseUrl || undefined,
      });
      setFeedback({ type: "ok", msg: "✓ 已保存，LLM 已切换" });
      setApiKey("");  // 清空（已存 DB）
      onSaved();
    } catch (e) {
      setFeedback({ type: "err", msg: `✗ ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setSaving(false);
    }
  };

  const clear = async () => {
    if (!confirm("确定清除 UI 配置？会回退到 .env 默认值。")) return;
    try {
      await api.clearLLM();
      setFeedback({ type: "ok", msg: "✓ 已清除，回退到 .env 配置" });
      setApiKey("");
      onSaved();
    } catch (e) {
      setFeedback({ type: "err", msg: `✗ ${e instanceof Error ? e.message : String(e)}` });
    }
  };

  const currentSource = settings?.db_config ? "DB 用户配置" : "env 默认";

  return (
    <section className="rounded-glass border border-border bg-bg-secondary p-5">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-[13px] font-semibold text-fg">
          LLM 配置
        </h2>
        <div className="flex items-center gap-2 text-xs">
          {settings?.available ? (
            <span className="px-2 py-0.5 rounded bg-success/10 text-success">
              ● 已连接 · {settings.active_model}
            </span>
          ) : (
            <span className="px-2 py-0.5 rounded bg-warning/5 text-warning">
              ○ 未连接
            </span>
          )}
          <span className="text-fg-muted">来源: {currentSource}</span>
        </div>
      </div>

      {/* 后端选择 —— v3: 紧凑分段控件（5 个后端铺成 2 列大卡太重，信息密度反而低） */}
      <div className="mb-4">
        <label className="text-[12px] text-fg-secondary block mb-1.5">后端</label>
        <div className="flex flex-wrap gap-1" role="group" aria-label="LLM 后端">
          {VISIBLE_BACKENDS.map((b) => {
            const info = BACKEND_LABELS[b];
            const active = backend === b;
            return (
              <button
                key={b}
                onClick={() => onBackendChange(b)}
                aria-pressed={active}
                title={info.desc}
                className={`h-8 px-2.5 rounded-md text-[12.5px] transition-colors ${
                  active
                    ? "bg-bg text-fg border border-accent/50"
                    : "text-fg-secondary border border-border hover:text-fg hover:border-border-hover"
                }`}
              >
                {info.name}
              </button>
            );
          })}
          {BACKEND_LABELS[backend]?.docUrl && (
            <a
              href={BACKEND_LABELS[backend].docUrl}
              target="_blank"
              rel="noreferrer"
              className="h-8 px-2 inline-flex items-center text-[11.5px] text-fg-muted hover:text-accent transition-colors"
              title="获取 API Key"
            >
              ↗ 拿 key
            </a>
          )}
        </div>
        <p className="mt-1.5 text-[11.5px] text-fg-muted">{BACKEND_LABELS[backend]?.desc}</p>
      </div>

      {/* Base URL */}
      {meta.needsBaseUrl && (
        <div className="mb-3">
          <label className="text-xs text-fg-secondary block mb-1.5">
            Base URL
            {backend === "deepseek" && (
              <span className="text-fg-muted ml-2">
                默认: <code className="text-fg">https://api.deepseek.com/v1</code>（已自动填好）
              </span>
            )}
            {backend === "minimax" && (
              <span className="text-fg-muted ml-2">
                默认: <code className="text-fg">https://api.minimaxi.com/v1</code>
                （MiniMax 官方 OpenAI 兼容端点；模型名带 <code className="text-fg">MiniMax-</code> 前缀）
              </span>
            )}
            {backend === "openai" && (
              <span className="text-fg-muted ml-2">
                Moonshot: <code className="text-fg">https://api.moonshot.cn/v1</code> · 阿里云百炼: <code className="text-fg">https://dashscope.aliyuncs.com/compatible-mode/v1</code>
              </span>
            )}
          </label>
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://..."
            className="w-full h-8 bg-bg border border-border rounded-md px-2.5 text-[13px] text-fg placeholder:text-fg-muted focus:outline-none focus:border-accent/60 font-mono transition-colors"
          />
        </div>
      )}

      {/* Model */}
      <div className="mb-3">
        <label className="text-xs text-fg-secondary block mb-1.5">模型</label>
        {presets.length > 0 ? (
          <div className="flex gap-2">
            <select
              value={presets.includes(model) ? model : "__custom__"}
              onChange={(e) => {
                if (e.target.value !== "__custom__") setModel(e.target.value);
                else setModel("");
              }}
              className="h-8 bg-bg border border-border rounded-md px-2.5 text-[13px] text-fg focus:outline-none focus:border-accent/60 transition-colors"
            >
              {presets.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
              <option value="__custom__">自定义...</option>
            </select>
            {!presets.includes(model) && (
              <input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="自定义模型名"
                className="flex-1 h-8 bg-bg border border-border rounded-md px-2.5 text-[13px] text-fg placeholder:text-fg-muted focus:outline-none focus:border-accent/60 transition-colors"
              />
            )}
          </div>
        ) : (
          <input
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="模型名..."
            className="w-full h-8 bg-bg border border-border rounded-md px-2.5 text-[13px] text-fg placeholder:text-fg-muted focus:outline-none focus:border-accent/60 transition-colors"
          />
        )}
      </div>

      {/* API Key */}
      {meta.needsKey && (
        <div className="mb-3">
          <label className="text-xs text-fg-secondary block mb-1.5">
            API Key
            {settings?.db_config?.has_key && (
              <span className="text-fg-muted ml-2">
                （当前: <code className="text-fg">{settings.db_config.api_key_masked}</code>，留空保留）
              </span>
            )}
          </label>
          <div className="flex gap-2">
            <input
              type={showKey ? "text" : "password"}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={settings?.db_config?.has_key ? "输入新 key 替换" : "sk-..."}
              className="flex-1 h-8 bg-bg border border-border rounded-md px-2.5 text-[13px] text-fg placeholder:text-fg-muted focus:outline-none focus:border-accent/60 font-mono transition-colors"
            />
            <button
              onClick={() => setShowKey((s) => !s)}
              className="p-2 text-fg-muted hover:text-fg"
              title={showKey ? "隐藏" : "显示"}
            >
              {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
        </div>
      )}

      {/* 操作按钮 */}
      <div className="flex items-center gap-2 mt-4">
        <button
          onClick={test}
          disabled={testing}
          className="h-8 text-[12.5px] px-3 rounded-md bg-bg border border-border text-fg hover:border-border-hover disabled:opacity-50 transition-colors flex items-center gap-1.5"
        >
          <Wrench size={12} />
          {testing ? "测试中..." : "测试连接"}
        </button>
        <button
          onClick={save}
          disabled={saving}
          className="h-8 text-[12.5px] px-3 rounded-md bg-accent text-[#062018] font-medium hover:bg-accent-hover disabled:opacity-50 transition-colors flex items-center gap-1.5"
        >
          <Save size={12} />
          {saving ? "保存中..." : "保存"}
        </button>
        {settings?.db_config && (
          <button
            onClick={clear}
            className="h-8 text-[12.5px] px-3 rounded-md bg-bg border border-border text-fg-secondary hover:text-danger hover:border-danger/60 transition-colors flex items-center gap-1.5"
          >
            <Trash2 size={12} />
            清除配置
          </button>
        )}
        <button
          onClick={onSaved}
          className="ml-auto text-xs px-2 py-1.5 text-fg-muted hover:text-fg transition"
          title="刷新"
        >
          <RefreshCw size={12} />
        </button>
      </div>

      {/* 反馈 */}
      {feedback && (
        <div
          className={`mt-3 text-xs px-2.5 py-1.5 rounded ${
            feedback.type === "ok"
              ? "bg-success/10 text-success"
              : "bg-danger/10 text-danger"
          }`}
        >
          {feedback.msg}
        </div>
      )}
    </section>
  );
}

function EnvConfigDisplay({
  env,
  activeSource,
}: {
  env: LLMSettingsPublic;
  activeSource: string;
}) {
  return (
    <details className="rounded-glass border border-border bg-bg-secondary group">
      <summary className="cursor-pointer px-5 py-3 text-[13px] text-fg-secondary hover:text-fg transition-colors select-none list-none flex items-center gap-2">
        <span className="text-fg-muted group-open:hidden" aria-hidden>▸</span>
        <span className="text-fg-muted hidden group-open:inline" aria-hidden>▾</span>
        .env 默认配置
        <span className="text-[11.5px] text-fg-muted">只读 · 仅作排障参考</span>
      </summary>
      <div className="px-5 pb-4 text-[12px] space-y-1 text-fg-secondary font-mono border-t border-border pt-3">
        <div>
          <span className="text-fg-muted">COCKPIT_LLM_BACKEND=</span>
          <span className="text-fg">{env.backend}</span>
        </div>
        <div>
          <span className="text-fg-muted">COCKPIT_LLM_MODEL=</span>
          <span className="text-fg">{env.model}</span>
        </div>
        <div>
          <span className="text-fg-muted">base_url=</span>
          <span className="text-fg">{env.base_url || "—"}</span>
        </div>
        <div>
          <span className="text-fg-muted">api_key=</span>
          <span className="text-fg">
            {env.has_key ? env.api_key_masked : "（未设置）"}
          </span>
        </div>
      </div>
      {activeSource === "env" && (
        <p className="text-[11.5px] text-fg-muted mt-2 font-sans">
          当前 LLM 正在使用此配置。在上方表单保存即可覆盖。
        </p>
      )}
    </details>
  );
}
