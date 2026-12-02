"use client";

/**
 * /board — 任务与项目看板（2026-12-02 从首页降级而来）。
 *
 * 保留完整的任务/项目 inline edit 与"完成即沉淀"入口；
 * 首页只呈现采集→认领→产出这条主链路，不再承载任务管理。
 */
import { useState } from "react";
import { MainBoard } from "@/components/MainBoard";
import { TopNav } from "@/components/TopNav";

export default function BoardPage() {
  const [refreshKey, setRefreshKey] = useState(0);
  return (
    <div className="min-h-screen bg-bg text-fg">
      <TopNav active="board" />
      <MainBoard refreshKey={refreshKey} embedded />
    </div>
  );
}
