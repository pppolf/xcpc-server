import { Request, Response } from 'express';
import User from '../models/user.model';
import {
  getTrackerApiKey, readAssociationTracker, TrackerError, trackerPlatform, trackerUserId, websiteTrackerPlatform,
} from '../services/association-tracker.service';
import { fail, success } from '../utils/response';

const DIFF_KEYS = [
  '0', '1-1199', '1200-1399', '1400-1599', '1600-1899', '1900-2099',
  '2100-2399', '2400-2599', '2600-2999', '3000+',
];
const MANAGER_ROLES = ['Teacher', 'Captain', 'Vice-Captain', 'Student-Coach'];
const isId = (id: unknown): id is string => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id);
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const isDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const isDailySeries = (value: unknown): value is [string, number][] =>
  Array.isArray(value) && value.every(row => Array.isArray(row) && isDay(row[0]) && isCount(row[1]));
const difficultyBuckets = (values: unknown): values is number[] =>
  Array.isArray(values) && values.length === DIFF_KEYS.length && values.every(isCount);

const targetWebsiteId = async (req: Request) => {
  const viewerId = req.user?.userId;
  if (!isId(viewerId)) throw new TrackerError('登录已过期，请重新登录', 401);
  const requestedId = req.query.userId;
  const target = requestedId === undefined || requestedId === '' ? viewerId : requestedId;
  if (!isId(target)) throw new TrackerError('队员 ID 不正确', 400);
  const targetId = target.toLowerCase();
  if (targetId !== viewerId.toLowerCase()) {
    const viewer = await User.findById(viewerId).select('role status').lean();
    if (viewer?.status !== 'Active' || !MANAGER_ROLES.includes(viewer.role)) {
      throw new TrackerError('无权查看其他队员的 CP Tracker 数据', 403);
    }
  }
  const user = await User.findById(targetId).select('studentId associationIdentity').lean();
  if (!user) throw new TrackerError('队员不存在', 404);
  return trackerUserId(user);
};

const trackerRoute = (handler: (req: Request, websiteId: string) => Promise<object>) =>
  async (req: Request, res: Response) => {
    try {
      const websiteId = await targetWebsiteId(req);
      if (!websiteId) return success(res, { linked: false, profileUrl: null });
      const data = await handler(req, websiteId);
      return success(res, { ...data, linked: true, profileUrl: `https://www.cwnupaa.com/profile/${websiteId}` });
    } catch (error) {
      if (error instanceof TrackerError) return fail(res, error.message, error.status, error.status);
      return fail(res, '读取 CP Tracker 数据失败，请稍后重试', 500, 500);
    }
  };

const difficultyMap = (counts: number[]) => Object.fromEntries(DIFF_KEYS.map((key, index) => [key, counts[index]]));

export const getChartData = trackerRoute(async (req, websiteId) => {
  const { period } = req.query;
  const key = await getTrackerApiKey();
  const dashboard = await readAssociationTracker(`/${websiteId}/dashboard`, key);
  const { dailyHeatmap, maxDifficultyHeatmap } = dashboard;
  const scope = period === '7d' ? dashboard.scope7Days : period === '1y' ? dashboard.scope1Year : dashboard.scope30Days;
  if (![dashboard.totalSolved, dashboard.last7DaysSolved, dashboard.last30DaysSolved, dashboard.thisYearSolved].every(isCount)
    || !isDailySeries(dailyHeatmap) || !isDailySeries(maxDifficultyHeatmap)
    || !scope || !difficultyBuckets(scope.difficultyDistribution)
    || !Array.isArray(scope.timeLabels) || !scope.timeLabels.every((date: unknown) => typeof date === 'string')
    || !Array.isArray(scope.timeDifficultyValues) || scope.timeDifficultyValues.length !== scope.timeLabels.length
    || !scope.timeDifficultyValues.every(difficultyBuckets)) {
    throw new TrackerError('协会官网 CP Tracker 图表数据格式异常，请稍后重试');
  }
  return {
    total: dashboard.totalSolved,
    last7Days: dashboard.last7DaysSolved,
    last30Days: dashboard.last30DaysSolved,
    thisYear: dashboard.thisYearSolved,
    difficultyStats: difficultyMap(scope.difficultyDistribution),
    activityStats: scope.timeDifficultyValues.map((counts: number[], index: number) => ({
      date: scope.timeLabels[index], ...difficultyMap(counts),
    })),
    calendarHeatmap: Object.fromEntries(dailyHeatmap.map(([date, count]) => [date, { count, problems: [] }])),
    calendarMaxDiff: Object.fromEntries(maxDifficultyHeatmap),
  };
});

const optionalText = (value: unknown, maxLength = 200) => {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || value.length > maxLength) throw new TrackerError('筛选参数不正确', 400);
  return value.trim() || undefined;
};
const optionalInteger = (value: unknown, min: number, max: number) => {
  const text = optionalText(value, 15);
  if (text === undefined) return undefined;
  const number = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(number) || number < min || number > max) {
    throw new TrackerError('分页或难度范围不正确', 400);
  }
  return number;
};
const linkFor = (value: unknown) => {
  try {
    if (typeof value !== 'string') return '';
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
};

export const getTableData = trackerRoute(async (req, websiteId) => {
  const query = req.query;
  const page = optionalInteger(query.page, 1, 1000000) ?? 1;
  const size = optionalInteger(query.size, 1, 100) ?? 10;
  const sources = optionalText(query.sources)?.split(',').map(source => websiteTrackerPlatform(source.trim())).filter(Boolean);
  if (sources && (sources.length > 20 || sources.some(source => source.length > 64))) {
    throw new TrackerError('来源筛选参数不正确', 400);
  }
  const minDiff = optionalInteger(query.minDiff, 0, 2147483647);
  const maxDiff = optionalInteger(query.maxDiff, 0, 2147483647);
  if (minDiff !== undefined && maxDiff !== undefined && minDiff > maxDiff) {
    throw new TrackerError('最低难度不能高于最高难度', 400);
  }
  const startTime = optionalText(query.startDate, 10);
  const endTime = optionalText(query.endDate, 10);
  if ((startTime && !isDay(startTime)) || (endTime && !isDay(endTime)) ||
    (startTime && endTime && startTime > endTime)) {
    throw new TrackerError('通过日期范围不正确', 400);
  }
  const payload = {
    page, size, sources, minDiff, maxDiff, startTime, endTime,
    problemId: optionalText(query.problemId, 100), keyword: optionalText(query.title), tags: optionalText(query.tags),
  };
  const key = await getTrackerApiKey();
  const result = await readAssociationTracker(`/${websiteId}/submissions`, key, payload);
  if (!isCount(result.total) || !Array.isArray(result.records)) {
    throw new TrackerError('协会官网 CP Tracker 题目列表格式异常，请稍后重试');
  }
  const list = result.records.map((record: any) => {
    if (!record || typeof record.platform !== 'string' || typeof record.problemId !== 'string'
      || typeof record.acTime !== 'string' || !Number.isFinite(Date.parse(record.acTime))
      || !isCount(record.difficulty)) {
      throw new TrackerError('协会官网 CP Tracker 题目记录格式异常，请稍后重试');
    }
    return {
      platform: trackerPlatform(record.platform),
      problemId: record.problemId,
      remoteId: String(record.practiceProblemId),
      title: typeof record.problemName === 'string' ? record.problemName : '',
      link: linkFor(record.problemUrl),
      solveTime: record.acTime,
      difficulty: record.difficulty,
      rawDifficulty: typeof record.problemDifficulty === 'string' ? record.problemDifficulty : 'N/A',
      tags: typeof record.problemTag === 'string' ? record.problemTag.split(/[,，]/).map((tag: string) => tag.trim()).filter(Boolean) : [],
    };
  });
  return { total: result.total, list, page, size };
});
