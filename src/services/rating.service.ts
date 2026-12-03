// src/services/rating.service.ts
import ContestRecord from "../models/contest-record.model";
import PracticeMonthStats from "../models/practice-stats.model";
import SeasonRating from "../models/season-rating.model";
import User from "../models/user.model";
import MonthlySnapshot from "../models/monthly-snapshot.model";
import { getCurrentSeason } from "./config.service";
import { currentExternalRating } from './external-rating.service';
import { fetchOjData } from "./crawler.service";

export const batchSettleLastMonth = async () => {
  const now = new Date();
  const currentSeason = getCurrentSeason();

  // 1. 确定时间窗口
  // "本月" (用于存新的快照)
  const thisYear = now.getFullYear();
  const thisMonth = now.getMonth() + 1;

  // "上月" (用于结算)
  let lastYear = thisYear;
  let lastMonth = thisMonth - 1;
  if (lastMonth === 0) {
    lastMonth = 12;
    lastYear -= 1;
  }

  console.log(
    `[Job] 开始结算: ${lastYear}-${lastMonth} -> ${thisYear}-${thisMonth}`,
  );

  const users = await User.find({ role: { $ne: "Teacher" } });
  let count = 0;

  for (const user of users) {
    const oldStats = user.ojStats || {
      codeforces: 0,
      atcoder: 0,
      nowcoder: 0,
      luogu: 0,
      cwnuoj: 0,
    };
    try {
      // 2. 现场爬取该用户“此时此刻”的总题数 (作为 10月1日 快照)
      const crawlerRes = await fetchOjData(user.ojInfo, oldStats);
      const currentTotal = crawlerRes.total;

      // 3. 寻找 “上个月初” 的快照
      const lastSnapshot = await MonthlySnapshot.findOne({
        userId: user._id,
        year: lastYear,
        month: lastMonth,
      });

      // 4. 计算增量 (差分)
      // 如果有上月快照，增量 = 现在(160) - 上月快照(100) = 60
      // 如果没有上月快照(新入队)，增量 = 现在(160) - 0 = 160
      const startTotal = lastSnapshot ? lastSnapshot.totalSolved : 0;
      const increment = Math.max(0, currentTotal - startTotal);

      console.log(
        `用户 ${user.realName}: 月初(${startTotal}) -> 月末(${currentTotal}) = 新增 ${increment}`,
      );

      // 5. 存入/更新 的统计表 (PracticeMonthStats)
      await PracticeMonthStats.findOneAndUpdate(
        { userId: user._id, year: lastYear, month: lastMonth },
        {
          $set: {
            problemCount: increment, // 覆盖掉之前可能不准的累加值
            season: currentSeason,
            isSettled: true, // 标记已结算
          },
        },
        { upsert: true, new: true },
      );

      // 7. 保存“本月初” 的快照，给下个月用
      await MonthlySnapshot.findOneAndUpdate(
        { userId: user._id, year: thisYear, month: thisMonth },
        {
          season: currentSeason,
          totalSolved: currentTotal,
        },
        { upsert: true },
      );

      // 8. 顺手更新 User 表的总缓存
      await User.updateOne({ _id: user._id }, { $set: { problemNumber: currentTotal } });

      count++;
      // 稍微慢一点，防止被 OJ 封
      await new Promise((r) => setTimeout(r, 2000));
    } catch (error) {
      console.error(`结算用户 ${user.realName} 失败:`, error);
    }
  }

  return count;
};

export const ensureContestRecordArchiveFields = async () => {
  const result = await ContestRecord.updateMany(
    { isArchived: { $exists: false } },
    {
      $set: {
        isArchived: false,
      },
    },
  );

  return result.modifiedCount || 0;
};

export const markContestRecordsArchivedBySeason = async (season: string) => {
  const result = await ContestRecord.updateMany(
    { season, isArchived: { $ne: true } },
    {
      $set: {
        isArchived: true,
        archivedAt: new Date(),
        archivedSeason: season,
      },
    },
  );

  return result.modifiedCount || 0;
};

export const getContestArchiveFields = (_season: string) => {
  return {
    isArchived: false,
  };
};

/**
 * 获取指定年月的全员快照
 * @param year 年份 (如 2023)
 * @param month 月份 (1-12)
 */
export const getMonthSnapshot = async (year: number, month: number) => {
  // 1. 直接查询该年月的快照表
  const snapshots = await MonthlySnapshot.find({
    year: year,
    month: month,
  })
    // 2. 关联查询 User 表，把 userId 变成具体的 { realName, studentId ... }
    .populate({
      path: "userId",
      select: "realName studentId college role trainingTeam", // 只取需要的字段
      // 3. 可选：过滤掉老师 (虽然快照表理论上不存老师，但加一层保险)
      match: { role: { $ne: "Teacher" } },
    })
    .lean(); // 转为普通 JS 对象，速度更快

  // 4. (可选) 过滤掉关联不到用户的脏数据（比如用户被删了，但快照还在）
  return snapshots.filter((s) => s.userId !== null);
};

export const archiveSeason = async (season: string) => {
  const users = await User.find({ role: { $ne: 'Teacher' } })
    .select('studentId associationIdentity associationOjSyncedUserId ojInfo.cwnuoj ratingInfo trainingTeam').lean();
  const rows = users.map(user => ({ user, score: currentExternalRating(user) }))
    .sort((a, b) => b.score.rating - a.score.rating || a.user.studentId.localeCompare(b.user.studentId));
  if (!rows.length) return;
  const archivedAt = new Date();
  await SeasonRating.bulkWrite(rows.map(({ user, score }, index) => ({
    updateOne: {
      filter: { userId: user._id, season },
      update: { $setOnInsert: {
        userId: user._id, season, finalRating: score.rating, ratingRule: 'external',
        website: score.ratingInfo.website, cwnuoj: score.ratingInfo.cwnuoj,
        trainingTeam: user.trainingTeam, rank: index + 1, createdAt: archivedAt, updatedAt: archivedAt,
      } },
      upsert: true, timestamps: false,
    },
  })));
};
