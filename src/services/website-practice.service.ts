import User from '../models/user.model';
import WebsitePracticeTotal from '../models/website-practice-total.model';
import {
  getTrackerApiKey, readAssociationTracker, TrackerError, TrackerUserNotFoundError,
  trackerPlatform, trackerUserId,
} from './association-tracker.service';

export interface WebsitePracticeRange {
  startAt: string;
  endAt: string;
}

export interface WebsitePractice {
  total: number;
  platforms: Record<string, number>;
  syncedAt?: Date;
}

const maxWebsiteId = '9223372036854775807';
const validIds = (ids: string[]) => [...new Set(ids.filter(id => /^[1-9]\d{0,18}$/.test(id)
  && (id.length < maxWebsiteId.length || id <= maxWebsiteId)))];
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const invalidResponse = () => new TrackerError('协会官网 CP Tracker 返回的刷题统计不完整，请稍后重试');

function platformCounts(entries: [unknown, unknown][]): WebsitePractice {
  const platforms = new Map<string, number>();
  let total = 0;
  for (const [raw, count] of entries) {
    if (typeof raw !== 'string' || !raw.trim() || !isCount(count)) throw invalidResponse();
    const name = trackerPlatform(raw);
    if (platforms.has(name) || ['__proto__', 'constructor', 'prototype'].includes(name)) throw invalidResponse();
    platforms.set(name, count);
    total += count;
  }
  if (!isCount(total)) throw invalidResponse();
  return { total, platforms: Object.fromEntries(platforms) };
}

function dashboardCounts(dashboard: unknown): WebsitePractice {
  if (!isObject(dashboard) || !isCount(dashboard.totalSolved) || !Array.isArray(dashboard.platformStats)) {
    throw invalidResponse();
  }
  const counts = platformCounts(dashboard.platformStats.map(row => [row?.name, row?.count]));
  if (counts.total !== dashboard.totalSolved) throw invalidResponse();
  return counts;
}

export async function getWebsitePractice(websiteIds: string[], range?: WebsitePracticeRange) {
  const ids = validIds(websiteIds);
  const result = new Map<string, WebsitePractice>();
  if (!ids.length) return result;
  if (!range) {
    const rows = await WebsitePracticeTotal.find({ _id: { $in: ids }, available: true }).lean();
    for (const row of rows) {
      if (!isCount(row.total)) continue;
      result.set(row._id, { total: row.total, platforms: Object.fromEntries(row.platforms.map(p => [p.name, p.count])),
        syncedAt: row.syncedAt });
    }
    return result;
  }
  const start = new Date(range.startAt), end = new Date(range.endAt);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start >= end) {
    throw new TrackerError('刷题统计的结束时间必须晚于开始时间', 400);
  }
  const key = await getTrackerApiKey();
  for (let i = 0; i < ids.length; i += 100) {
    const userIds = ids.slice(i, i + 100);
    const { byUser } = await readAssociationTracker('/practice-counts', key,
      { userIds, startAt: start.toISOString(), endAt: end.toISOString() });
    if (!isObject(byUser)) throw invalidResponse();
    for (const id of userIds) {
      if (!Object.prototype.hasOwnProperty.call(byUser, id)) continue; // A known user with no solves is returned as {}.
      const counts = byUser[id];
      if (!isObject(counts)) throw invalidResponse();
      result.set(id, platformCounts(Object.entries(counts)));
    }
  }
  return result;
}

async function writeSnapshot(id: string, requestedAt: Date, counts: WebsitePractice | null) {
  try {
    await WebsitePracticeTotal.updateOne({
      _id: id, syncedAt: { $lt: requestedAt },
    }, { $set: {
      syncedAt: requestedAt, available: counts !== null, total: counts?.total ?? null,
      platforms: Object.entries(counts?.platforms ?? {}).map(([name, count]) => ({ name, count })),
    } }, { upsert: true });
  } catch (error) {
    // A newer snapshot (including a confirmed deletion) already owns this ID.
    if (!(isObject(error) && error.code === 11000 && isObject(error.keyPattern) && error.keyPattern._id === 1)) throw error;
  }
}

export async function syncWebsitePractice(options: { dryRun?: boolean } = {}) {
  const members = await User.find({ role: { $ne: 'Teacher' }, 'associationIdentity.userId': { $exists: true } })
    .select('studentId associationIdentity.userId associationIdentity.studentId').lean();
  const ids = validIds(members.map(trackerUserId).filter((id): id is string => id !== null));
  const result = { total: ids.length, synced: 0, unavailable: 0, failed: 0 };
  if (!ids.length) return result;
  const key = await getTrackerApiKey();
  for (let i = 0; i < ids.length; i += 4) {
    const batch = await Promise.allSettled(ids.slice(i, i + 4).map(async id => {
      const requestedAt = new Date();
      let counts: WebsitePractice | null;
      try {
        const dashboard = await readAssociationTracker(`/${id}/dashboard`, key);
        counts = dashboardCounts(dashboard);
      } catch (error) {
        if (!(error instanceof TrackerUserNotFoundError)) {
          throw error;
        }
        counts = null;
      }
      if (!options.dryRun) await writeSnapshot(id, requestedAt, counts);
      return counts ? 'synced' as const : 'unavailable' as const;
    }));
    for (const item of batch) {
      if (item.status === 'rejected') result.failed++;
      else result[item.value]++;
    }
  }
  return result;
}
