import User, { type IUser } from '../models/user.model';
import { refreshRatingAfterBindingChange } from './external-rating.service';
import { getTrackerApiKey, readAssociationTracker, TrackerError, trackerUserId } from './association-tracker.service';

const platforms = ['cf', 'at', 'nc', 'lg', 'cwnuoj'] as const;
const batchSize = 100;
type WebsiteAccounts = Pick<IUser['ojInfo'], typeof platforms[number]>;
type Member = Pick<IUser, '_id' | 'studentId' | 'associationIdentity'>;
type TrainingMember = Pick<IUser, 'studentId' | 'associationIdentity' | 'ojInfo' | 'associationOjSyncedUserId'>;

export const getWebsiteTrainingAccount = (member: TrainingMember, platform: 'nc' | 'cwnuoj') => {
  const websiteId = trackerUserId(member);
  if (!websiteId || member.associationOjSyncedUserId !== websiteId) return '';
  return member.ojInfo?.[platform]?.trim() || '';
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const readAccounts = async (ids: string[], apiKey: string) => {
  const result = await readAssociationTracker('/oj-accounts', apiKey, { userIds: [...new Set(ids)] });
  if (!isRecord(result.byUser)) throw new TrackerError('协会官网 OJ 绑定数据格式异常，请稍后重试');
  return result.byUser;
};

const parseAccounts = (row: unknown): WebsiteAccounts | null => {
  if (!isRecord(row)) return null;
  const accounts = {} as WebsiteAccounts;
  for (const platform of platforms) {
    const value = row[platform];
    if (value !== null && typeof value !== 'string') return null;
    accounts[platform] = value?.trim() ?? '';
  }
  return accounts;
};

const sameBinding = (member: Member, websiteId: string) => ({
  _id: member._id,
  studentId: member.studentId,
  'associationIdentity.studentId': member.studentId,
  'associationIdentity.userId': websiteId,
});

const updateFor = (member: Member, websiteId: string, accounts: WebsiteAccounts, requestedAt: Date) => ({
  filter: {
    ...sameBinding(member, websiteId),
    $or: [{ associationOjSyncedAt: null }, { associationOjSyncedAt: { $lt: requestedAt } }],
  },
  update: {
    $set: {
      ...Object.fromEntries(platforms.map(platform => [`ojInfo.${platform}`, accounts[platform]])),
      associationOjSyncedAt: requestedAt,
      associationOjSyncedUserId: websiteId,
    },
  },
});

export const syncMemberOjAccounts = async (userId: string) => {
  const member = await User.findById(userId).select('studentId associationIdentity associationOjSyncedUserId ojInfo.cwnuoj').lean();
  if (!member) throw new TrackerError('队员不存在', 404);
  const websiteId = trackerUserId(member);
  if (!websiteId) throw new TrackerError('请先使用协会官网账号登录，绑定后再同步 OJ 账号', 409);

  const apiKey = await getTrackerApiKey();
  const requestedAt = new Date();
  const rows = await readAccounts([websiteId], apiKey);
  const accounts = parseAccounts(rows[websiteId]);
  if (!accounts) throw new TrackerError('协会官网未返回完整的 OJ 绑定信息，请稍后重试');
  const { filter, update } = updateFor(member, websiteId, accounts, requestedAt);
  const saved = await User.findOneAndUpdate(filter, update, { new: true }).select('ojInfo associationOjSyncedAt').lean()
    ?? await User.findOne(sameBinding(member, websiteId)).select('ojInfo associationOjSyncedAt').lean();
  if (!saved) throw new TrackerError('协会官网绑定已变化，请重新同步', 409);
  if (member.associationOjSyncedUserId !== websiteId || member.ojInfo?.cwnuoj !== saved.ojInfo?.cwnuoj) {
    refreshRatingAfterBindingChange(userId);
  }
  return { ojInfo: saved.ojInfo, associationOjSyncedAt: saved.associationOjSyncedAt ?? null };
};

export const syncAllMemberOjAccounts = async () => {
  const users = await User.find({ 'associationIdentity.userId': { $exists: true } })
    .select('studentId associationIdentity').lean();
  const linked = users.flatMap(member => {
    const websiteId = trackerUserId(member);
    return websiteId ? [{ member, websiteId }] : [];
  });
  if (!linked.length) return { synced: 0, skipped: 0, failed: 0 };

  const apiKey = await getTrackerApiKey();
  let synced = 0;
  let skipped = 0;
  let failed = 0;
  for (let index = 0; index < linked.length; index += batchSize) {
    const batch = linked.slice(index, index + batchSize);
    const requestedAt = new Date();
    try {
      const rows = await readAccounts(batch.map(({ websiteId }) => websiteId), apiKey);
      const operations = batch.flatMap(({ member, websiteId }) => {
        const accounts = parseAccounts(rows[websiteId]);
        return accounts ? [{ updateOne: updateFor(member, websiteId, accounts, requestedAt) }] : [];
      });
      const matched = operations.length ? (await User.bulkWrite(operations, { ordered: false })).matchedCount : 0;
      synced += matched;
      skipped += operations.length - matched;
      failed += batch.length - operations.length;
    } catch {
      failed += batch.length;
    }
  }
  return { synced, skipped, failed };
};
