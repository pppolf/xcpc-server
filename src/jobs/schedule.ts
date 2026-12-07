// src/jobs/schedule.ts
import cron from "node-cron";
import { refreshAllMembers } from "../services/crawler.service";
import { batchSettleLastMonth } from "../services/rating.service";
import { syncAllMemberOjAccounts } from '../services/association-oj-bindings.service';
import { TrackerError } from '../services/association-tracker.service';
import { syncExternalRatings } from '../services/external-rating.service';
import { syncScheduledTrainings } from '../services/training-sync.service';
import { syncWebsitePractice } from '../services/website-practice.service';

// 初始化定时任务
export const initScheduledJobs = () => {
  console.log("[Job] 定时任务系统已启动...");

  cron.schedule("15 * * * *", async () => {
    try {
      const { synced, unavailable, failed } = await syncWebsitePractice();
      console.log(`[Job] 官网累计刷题统计：同步 ${synced}，账号不存在 ${unavailable}，失败 ${failed}`);
    } catch {
      console.error('[Job] 官网累计刷题统计同步失败，请检查官网数据接入与数据库连接');
    }
  }, { timezone: 'Asia/Shanghai', noOverlap: true });

  // 每日北京时间 03:00，先同步账号绑定，再同步公开 Rating、刷题数和训练成绩。
  cron.schedule("0 3 * * *", async () => {
    try {
      const { synced, skipped, failed } = await syncAllMemberOjAccounts();
      console.log(`[Job] 协会官网 OJ 绑定同步: 成功 ${synced}，跳过 ${skipped}，失败 ${failed}`);
    } catch (error) {
      console.error('[Job] 协会官网 OJ 绑定同步失败', error instanceof TrackerError ? error.message : '请检查数据接入配置');
    }
    try {
      const { count, failed, skipped } = await syncExternalRatings();
      console.log(`[Job] 公开 Rating 同步：完成 ${count}，读取失败 ${failed}，跳过 ${skipped}`);
    } catch {
      console.error('[Job] 公开 Rating 同步失败');
    }
    console.log("[Job] ⏰ 触发每日自动爬虫...");
    try {
      const result = await refreshAllMembers();
      console.log(
        `[Job] 每日爬虫结束: 成功 ${result.successCount}, 失败 ${result.failCount}`,
      );
    } catch (e) {
      console.error("[Job] 每日爬虫异常:", e);
      return;
    }
    try {
      const { synced, failed, skipped } = await syncScheduledTrainings();
      console.log(`[Job] 训练自动同步完成: 成功 ${synced}，失败 ${failed}，跳过 ${skipped}`);
    } catch (e) {
      console.error("[Job] 训练自动同步异常:", e);
    }
  }, { timezone: 'Asia/Shanghai', noOverlap: true });

  // 任务 2: 每月 1 号凌晨 04:00 统计上月刷题数
  cron.schedule("0 4 1 * *", async () => {
    console.log("[Job] 📅 触发月度刷题统计...");
    try {
      const count = await batchSettleLastMonth();
      console.log(`[Job] 月度结算完成，共处理 ${count} 人`);
    } catch (e) {
      console.error("[Job] 月度结算异常:", e);
    }
  });
};
