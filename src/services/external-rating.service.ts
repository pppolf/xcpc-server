import User, { type IUser } from '../models/user.model';
import { trackerUserId } from './association-tracker.service';
import { fetchOjRatings, fetchWebsiteRatings } from './public-rating-sources.service';

type RatingMember = Pick<IUser, 'studentId' | 'associationIdentity' | 'associationOjSyncedUserId' | 'ratingInfo'>
  & { ojInfo?: { cwnuoj?: string } };

function ratingAccounts(member: RatingMember) {
  const websiteId = trackerUserId(member);
  const uid = member.ojInfo?.cwnuoj?.trim() ?? '';
  // Earlier member records stored an explicit OJ UID before website login existed.
  const staleIdentity = member.associationIdentity && !websiteId;
  const staleOwner = member.associationOjSyncedUserId && member.associationOjSyncedUserId !== websiteId;
  const ojUid = !staleIdentity && !staleOwner && /^[1-9]\d*$/.test(uid) && Number.isSafeInteger(Number(uid))
    ? uid : null;
  return { websiteId, ojUid };
}

const combinedRating = (website: number | null, cwnuoj: number | null) =>
  (website ?? 0) * 0.5 + (cwnuoj ?? 0) * 0.5;

export function currentExternalRating(member: RatingMember) {
  const { websiteId, ojUid } = ratingAccounts(member);
  const cache = member.ratingInfo;
  const website = websiteId && cache?.websiteId === websiteId ? cache.website ?? null : null;
  const cwnuoj = ojUid && cache?.ojUid === ojUid ? cache.cwnuoj ?? null : null;
  const syncedAt = cache?.websiteId === websiteId && cache.ojUid === ojUid ? cache.syncedAt ?? null : null;
  return { rating: combinedRating(website, cwnuoj), ratingInfo: { website, cwnuoj, syncedAt } };
}

export const presentUserRating = <T extends RatingMember>(member: T) => ({ ...member, ...currentExternalRating(member) });

export async function syncExternalRatings(options: { dryRun?: boolean; userId?: string } = {}) {
  const members = await User.find({ role: { $ne: 'Teacher' }, ...(options.userId ? { _id: options.userId } : {}) })
    .select('studentId associationIdentity.userId associationIdentity.studentId associationOjSyncedUserId ojInfo.cwnuoj ratingInfo')
    .lean();
  const rows = members.map(member => ({ member, ...ratingAccounts(member) }));
  const ids = (key: 'websiteId' | 'ojUid') => [...new Set(rows.flatMap(row => row[key] ? [row[key]] : []))];
  const [siteRatings, ojRatings] = await Promise.all([
    fetchWebsiteRatings(ids('websiteId')), fetchOjRatings(ids('ojUid')),
  ]);
  const result = { count: 0, failed: 0, skipped: 0, total: members.length };
  for (const { member, websiteId, ojUid } of rows) {
    const previous = currentExternalRating(member).ratingInfo;
    // An absent response entry means an upstream failure. An explicit null is
    // a successful lookup that confirmed the account has no published score.
    const websiteRead = websiteId ? siteRatings.get(websiteId) : null;
    const ojRead = ojUid ? ojRatings.get(ojUid) : null;
    const incomplete = websiteRead === undefined || ojRead === undefined;
    const website = websiteRead === undefined ? previous.website : websiteRead;
    const cwnuoj = ojRead === undefined ? previous.cwnuoj : ojRead;
    if (!options.dryRun) {
      const priorCheck = member.ratingInfo?.checkedAt;
      const checkedAt = new Date(Math.max(Date.now(), (priorCheck?.getTime() ?? 0) + 1));
      const saved = await User.updateOne({
        _id: member._id, role: { $ne: 'Teacher' }, studentId: member.studentId,
        'associationIdentity.userId': member.associationIdentity?.userId ?? null,
        'associationIdentity.studentId': member.associationIdentity?.studentId ?? null,
        associationOjSyncedUserId: member.associationOjSyncedUserId ?? null,
        'ojInfo.cwnuoj': member.ojInfo?.cwnuoj ?? null,
        'ratingInfo.checkedAt': priorCheck ?? null,
      }, { $set: {
        rating: combinedRating(website, cwnuoj),
        ratingInfo: { websiteId, ojUid, website, cwnuoj, checkedAt, syncedAt: incomplete ? previous.syncedAt : checkedAt },
      } });
      if (!saved.matchedCount) {
        result.skipped++;
        continue;
      }
    }
    if (incomplete) result.failed++;
    else result.count++;
  }
  return result;
}

// Login and binding edits should complete even when a public site is slow.
export function refreshRatingAfterBindingChange(userId: string) {
  void syncExternalRatings({ userId }).catch(() => console.warn('[Rating] 绑定变更后的同步失败，将在下次全队同步时重试'));
}
