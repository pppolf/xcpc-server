import type { ITraining } from '../models/training.model';
import User from '../models/user.model';

export type BeforeTrainingSyncSave = (training: ITraining) => Promise<void>;

export const getTrainingSyncMembers = (training: ITraining) => {
  const previousMemberIds = (training.ranklist || []).map(row => row.userId).filter(Boolean);
  return User.find({
    role: { $ne: 'Teacher' },
    ...(previousMemberIds.length
      ? { $or: [{ status: 'Active' }, { _id: { $in: previousMemberIds } }] }
      : { status: 'Active' }),
  });
};

export const saveTrainingSync = async (
  training: ITraining,
  ranklist: ITraining['ranklist'],
  beforeSave?: BeforeTrainingSyncSave,
) => {
  const previous = training.ranklist || [];
  const previousById = new Map(previous.filter(row => row.userId).map(row => [String(row.userId), row]));
  const refreshedIds = new Set(ranklist.map(row => String(row.userId)));
  training.ranklist = ranklist.map(row => {
    const old = previousById.get(String(row.userId));
    const unresolved = ['unbound', 'invalid-id', 'not-participating', 'ambiguous', 'vp-unbound'].includes(row.syncStatus);
    // A missing current association binding or source record cannot verify a historical zero.
    return old && unresolved && (old.syncStatus === 'synced' || old.isPassed || old.solved > 0) ? old : row;
  }).concat(previous.filter(row => !refreshedIds.has(String(row.userId))));
  await beforeSave?.(training);
  training.lastSyncedAt = new Date();
  training.markModified('ranklist');
  await training.save();
  return training;
};
