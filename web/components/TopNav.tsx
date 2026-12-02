"use client";

/**
 * TopNav — v3 全局顶栏（2026-12-02 立）
 *
 * 设计原则（见 PRODUCT.md / DESIGN.md）：
 * - 导航按「对象」组织，不混动作：本周 / 资产 / 产出 / 任务 / 设置
 * - 顶栏是外壳，不是内容；高度 56px、单行、可横向滚动（窄屏）
 * - 当前页只靠底色 + 文字色区分，不加下划线/发光
 *
 * 用法：<TopNav active="week" right={<...>} />
 */
import Link from "next/link";
import type { ReactNode } from "react";

export type TopNavSection = "week" | "assets" | "output" | "board" | "settings";

const ITEMS: { key: TopNavSection; href: string; label: string }[] = [
  { key: "week", href: "/", label: "本周" },
  { key: "assets", href: "/achievements", label: "成就" },
  { key: "output", href: "/report", label: "产出" },
  { key: "board", href: "/board", label: "任务" },
  { key: "settings", href: "/settings", label: "设置" },
];

export function TopNav({
  active,
  right,
  maxWidth = 1120,
}: {
  active?: TopNavSection;
  right?: ReactNode;
  maxWidth?: number;
}) {
  return (
    <header className="sticky top-0 z-30 bg-bg border-b border-border">
      <div
        className="mx-auto h-14 px-4 sm:px-6 flex items-center gap-2 sm:gap-6"
        style={{ maxWidth }}
      >
        <Link
          href="/"
          className="shrink-0 flex items-center gap-2 text-[15px] font-semibold tracking-tight text-fg"
        >
          <span className="inline-block h-1.5 w-1.5 rounded-full bg-accent" aria-hidden />
          Cockpit
        </Link>

        <nav
          aria-label="主导航"
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {ITEMS.map((item) => {
            const isActive = item.key === active;
            return (
              <Link
                key={item.key}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={`shrink-0 px-2.5 py-1 rounded-md text-[13px] transition-colors ${
                  isActive
                    ? "bg-bg-tertiary text-fg"
                    : "text-fg-secondary hover:text-fg hover:bg-bg-tertiary/60"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        {right ? <div className="shrink-0 flex items-center gap-2">{right}</div> : null}
      </div>
    </header>
  );
}