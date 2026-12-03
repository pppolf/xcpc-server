import GlobalSetting from '../models/global-setting.model';
import Training, { type ITraining } from '../models/training.model';
import { parseAndSyncAssociationBoard } from '../utils/association-board-training';
import { parseAndSyncCWNUOJRank } from '../utils/cwnuoj-training';
import { parseAndSyncNowCoderRank } from '../utils/nowcoder-training';
import type { BeforeTrainingSyncSave } from '../utils/training-sync-persistence';
import { parseTrainingSyncDeadline } from '../utils/training-sync-deadline';
import { parseAndSyncRank } from '../utils/vjudge';
import { parseAndSyncVpHistory } from '../utils/vp-system-training';
import { syncAllMemberOjAccounts } from './association-oj-bindings.service';

const synchronizers: Partial<Record<ITraining['platform'], (
  training: ITraining, beforeSave?: BeforeTrainingSyncSave,
) => Promise<ITraining>>> = {
  VJUDGE: parseAndSyncRank,
  NOWCODER: parseAndSyncNowCoderRank,
  CWNUOJ: parseAndSyncCWNUOJRank,
  ASSOCIATION_BOARD: parseAndSyncAssociationBoard,
  VP_SYSTEM: parseAndSyncVpHistory,
};

export const trainingSyncPlatforms = Object.keys(synchronizers);

export const migrateLegacyTrainingSyncDeadline = async () => {
  const setting = await GlobalSetting.findOne({ key: 'TRAINING_AUTO_SYNC_DEADLINE' }).lean();
  if (typeof setting?.value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(setting.value)) return;
  let lastDayStart: Date | null;
  try {
    lastDayStart = parseTrainingSyncDeadline(`${setting.value} 00:00:00`);
  } catch {
    return;
  }
  if (!lastDayStart) return;

  // The previous date included the whole day. Copy it only to records without a per-training choice.
  const autoSyncDeadline = new Date(lastDayStart.getTime() + 24 * 60 * 60 * 1000);
  await Training.updateMany(
    { platform: { $in: trainingSyncPlatforms }, autoSyncDeadline: { $exists: false } },
    { $set: { autoSyncDeadline }, $inc: { __v: 1 } },
    { timestamps: false },
  );
};

export const syncTraining = async (training: ITraining, beforeSave?: BeforeTrainingSyncSave) => {
  if (!Object.prototype.hasOwnProperty.call(synchronizers, training.platform)) return training;
  return synchronizers[training.platform]!(training, beforeSave);
};

const openTrainingSyncFilter = () => {
  const now = new Date(Date.now());
  return {
    startTime: { $lte: now },
    platform: { $in: trainingSyncPlatforms },
    autoSyncDeadline: { $gt: now },
  };
};

class TrainingAutoSyncExpired extends Error {}

export const syncScheduledTrainings = async () => {
  const candidates = await Training.find(openTrainingSyncFilter()).select('_id').sort({ startTime: -1 }).lean();
  const result = { synced: 0, failed: 0, skipped: 0 };
  for (const { _id } of candidates) {
    try {
      const training = await Training.findOne({ _id, ...openTrainingSyncFilter() });
      if (!training?.autoSyncDeadline) {
        result.skipped++;
        continue;
      }
      const deadline = training.autoSyncDeadline.getTime();
      await syncTraining(training, async () => {
        // A fetch may cross this cutoff. The document version also guards concurrent settings changes.
        if (Date.now() >= deadline) throw new TrainingAutoSyncExpired();
      });
      result.synced++;
    } catch (error) {
      if (error instanceof TrainingAutoSyncExpired) {
        result.skipped++;
        continue;
      }
      result.failed++;
      console.error(`[Job] 训练 ${_id} 自动同步失败:`, error instanceof Error ? error.message : '未知错误');
    }
  }
  return result;
};

export const syncTrainingHistory = async () => {
  const bindings = await syncAllMemberOjAccounts();
  if (bindings.failed || bindings.skipped) {
    throw new Error(`官网 OJ 绑定同步未完成（失败 ${bindings.failed}、跳过 ${bindings.skipped}），本次历史成绩未更新`);
  }

  const filter = { platform: { $in: trainingSyncPlatforms }, startTime: { $lte: new Date() } };
  const candidates = await Training.find(filter).select('_id platform').sort({ startTime: 1 }).lean();
  const synced: string[] = [];
  const failed: { id: string; platform: string; reason: string }[] = [];
  for (const candidate of candidates) {
    const id = String(candidate._id);
    try {
      const training = await Training.findOne({ _id: candidate._id, ...filter });
      if (!training) throw new Error('训练已删除或数据来源已修改');
      await syncTraining(training);
      synced.push(id);
    } catch (error) {
      failed.push({ id, platform: candidate.platform, reason: error instanceof Error ? error.message : '未知错误' });
    }
  }
  return { bindings, synced, failed };
};
