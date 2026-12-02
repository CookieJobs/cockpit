"use client";

/**
 * 首页 = 本周流水线（2026-12-02 v3）。
 *
 * 看板式首页已降级到 /board：任务与项目是采集来源之一，不是产品中心。
 * 见 PRODUCT.md 主链路 与 docs/changelog/2026-12-02-week-pipeline-home.md。
 */
import { WeekPipeline } from "@/components/WeekPipeline";

export default function HomePage() {
  return <WeekPipeline />;
}
