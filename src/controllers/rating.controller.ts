import { Request, Response } from 'express';
import { getMonthSnapshot } from '../services/rating.service';
import { success, fail } from '../utils/response';
import User from '../models/user.model';
import SeasonRating from '../models/season-rating.model';
import type { IUser } from '../models/user.model';
import { currentExternalRating } from '../services/external-rating.service';
import { getCurrentSeason } from '../services/config.service';

export const getSnapshotData = async (req: Request, res: Response) => {
  try {
    // 从 query 获取参数: /api/snapshots?year=2023&month=10
    const { year, month } = req.query;

    if (!year || !month) {
      return fail(res, '请提供年份和月份');
    }

    const data = await getMonthSnapshot(Number(year), Number(month));
    
    success(res, data);
  } catch (error: any) {
    fail(res, error.message || '获取快照失败', 500);
  }
};

async function currentLeaderboard() {
  const users = await User.find({ role: { $ne: 'Teacher' } })
    .select('realName studentId college role trainingTeam status associationIdentity associationOjSyncedUserId ojInfo.cwnuoj ratingInfo')
    .lean();

  return users.map(user => {
    const { rating, ratingInfo } = currentExternalRating(user);
    return {
      userId: user._id, realName: user.realName, studentId: user.studentId, college: user.college,
      role: user.role, trainingTeam: user.trainingTeam, status: user.status,
      total: rating, website: ratingInfo.website, cwnuoj: ratingInfo.cwnuoj, ratingRule: 'external',
    };
  }).sort((a, b) => b.total - a.total || a.studentId.localeCompare(b.studentId));
}

type ArchiveMember = Pick<IUser, '_id' | 'realName' | 'studentId' | 'college' | 'role' | 'trainingTeam' | 'status'>;

async function archivedLeaderboard(season: string) {
  const records = await SeasonRating.find({ season })
    .populate<{ userId: ArchiveMember | null }>('userId', 'realName studentId college role trainingTeam status')
    .sort({ finalRating: -1, rank: 1, _id: 1 })
    .lean();

  return records.map(record => {
    const member = record.userId;
    const external = record.ratingRule === 'external';
    return {
      userId: member?._id, realName: member?.realName ?? '未知用户', studentId: member?.studentId ?? 'N/A',
      college: member?.college ?? '', role: member?.role ?? 'Member',
      trainingTeam: record.trainingTeam ?? member?.trainingTeam, status: member?.status ?? 'Active',
      total: record.finalRating, ratingRule: external ? 'external' : 'legacy',
      website: external ? record.website ?? null : null, cwnuoj: external ? record.cwnuoj ?? null : null,
    };
  });
}

export const getLeaderboard = async (req: Request, res: Response) => {
  try {
    if (req.query.season !== undefined && typeof req.query.season !== 'string') {
      return fail(res, '赛季参数无效', 400, 400);
    }
    const currentSeason = getCurrentSeason();
    const season = req.query.season || currentSeason;
    const isCurrent = season === currentSeason;
    const [list, archives] = await Promise.all([
      isCurrent ? currentLeaderboard() : archivedLeaderboard(season),
      SeasonRating.distinct('season'),
    ]);
    const seasons = [...new Set([...archives, currentSeason])].sort().reverse();
    success(res, { season, isCurrent, seasons, list });
  } catch {
    fail(res, '获取排行榜失败', 500, 500);
  }
};
