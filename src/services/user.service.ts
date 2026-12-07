import User, { IUser } from '../models/user.model';
import bcrypt from 'bcryptjs';
import { trackerUserId, TrackerError } from './association-tracker.service';
import { getWebsitePractice } from './website-practice.service';
import { practiceDateRange, practiceOrder } from '../utils/member-practice-query';
import { isSystemAccount } from './auth.service';

// 查询参数接口
interface UserQuery {
  realName?: string;
  college?: string;
  grade?: string;
  gender?: string;
  role?: string;
  status?: string;
  trainingTeam?: string;
  account?: string;
  username?: string; // 登录查找用
  studentId?: string; // 登录查找用
  page?: string;
  pageSize?: string;
  startDate?: string;
  endDate?: string;
  practiceSort?: string;
}

// 辅助函数：加密密码
const hashPassword = async (password: string) => {
  const salt = await bcrypt.genSalt(10);
  return await bcrypt.hash(password, salt);
};

// Website bindings are written by the integration. VJudge has its own self-service endpoint.
const protectedMemberFields = new Set([
  'rating', 'ratingInfo', 'associationIdentity', 'associationOjSyncedAt', 'associationOjSyncedUserId',
  'ojInfo', 'problemNumber', 'ojStats', 'websitePracticeCount', 'websitePracticePlatforms',
  'websitePracticeSyncedAt', 'websitePracticeStatus', '__proto__', 'constructor',
]);
const memberFields = (input: Partial<IUser>): Partial<IUser> => {
  return Object.fromEntries(Object.entries(input).filter(([key]) =>
    !protectedMemberFields.has(key) && !key.startsWith('$') && !key.includes('.'),
  ));
};

export const createUser = async (userData: IUser) => {
  const fields = memberFields(userData);
  // 1. 设置默认密码并加密
  const plainPassword = fields.password || '123456';
  fields.password = await hashPassword(plainPassword);
  
  return await User.create(fields);
};

export const batchCreateUsers = async (users: IUser[]) => {
  // 1. 预先加密默认密码 (所有导入用户初始密码相同，只需加密一次)
  const defaultHashedPassword = await hashPassword('123456');

  const operations = users.map((user) => ({
    updateOne: {
      filter: { studentId: user.studentId },
      update: {
        $set: {
          ...memberFields(user),
          password: user.password ? bcrypt.hashSync(user.password, 10) : defaultHashedPassword,
        },
      },
      upsert: true,
    },
  }));
  return await User.bulkWrite(operations);
};

type PracticeQuery = Pick<UserQuery, 'startDate' | 'endDate'>;

type WebsiteCounts = Awaited<ReturnType<typeof getWebsitePractice>>;
function practiceFields(id: string | null, counts: WebsiteCounts) {
  const score = id ? counts.get(id) : undefined;
  return {
    websitePracticeStatus: !id ? 'unbound' : score ? 'ready' : 'unavailable',
    websitePracticeCount: score?.total ?? null,
    websitePracticePlatforms: score?.platforms ?? null,
    websitePracticeSyncedAt: score?.syncedAt ?? null,
    problemNumber: score?.total ?? null,
  };
}

function loadMemberPractice(
  members: Pick<IUser, 'studentId' | 'associationIdentity'>[], range: ReturnType<typeof practiceDateRange>,
) {
  const ids = members.map(trackerUserId);
  const uniqueIds = [...new Set(ids.filter((id): id is string => id !== null))];
  return getWebsitePractice(uniqueIds, range);
}

export const findAllUsers = async (query: UserQuery) => {
  const matchStage: any = {};

  // 1. 构建筛选条件 ($match)
  // 默认隐藏管理员
  if (!query.role && !query.account && !query.username && !query.studentId) {
    matchStage.role = { $ne: 'Teacher' }; 
  }

  // Treat search input as literal text, including punctuation typed in real time.
  const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (query.realName) matchStage.realName = { $regex: escapeRegex(query.realName), $options: 'i' };
  if (query.college) matchStage.college = { $regex: escapeRegex(query.college), $options: 'i' };
  if (query.grade) matchStage.grade = { $regex: escapeRegex(query.grade), $options: 'i' };
  if (query.account) {
    const pattern = { $regex: escapeRegex(query.account), $options: 'i' };
    matchStage.$or = [{ username: pattern }, { studentId: pattern }];
  }

  // 精确查询
  if (query.gender) matchStage.gender = query.gender;
  if (query.role) matchStage.role = query.role;
  if (query.status) matchStage.status = query.status;
  if (query.trainingTeam) matchStage.trainingTeam = query.trainingTeam;
  if (query.username) matchStage.username = query.username;
  if (query.studentId) matchStage.studentId = query.studentId;

  const range = practiceDateRange(query);
  const order = practiceOrder(query.practiceSort);
  const page = Number(query.page ?? 1);
  const pageSize = Number(query.pageSize ?? 10);
  if (![page, pageSize].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new TrackerError('分页参数必须为正整数', 400);
  }

  // Rank the full set before slicing. Only read full profiles for the requested page.
  const candidates = await User.find(matchStage).select('role studentId associationIdentity.userId associationIdentity.studentId').lean();
  const counts = await loadMemberPractice(candidates, range);
  const ranked = candidates.map(row => ({ ...row, ...practiceFields(trackerUserId(row), counts) })).sort(order);
  const start = (page - 1) * pageSize;
  const selected = ranked.slice(start, start + pageSize);
  const profiles = selected.length ? await User.find({ ...matchStage, _id: { $in: selected.map(row => row._id) } })
    .select('-password -__v -problemNumber -ojStats').lean() : [];
  const byProfileId = new Map(profiles.map(user => [String(user._id), user]));
  const list = selected.flatMap(row => {
    const user = byProfileId.get(String(row._id));
    if (!user) return [];
    return [{ ...user, ...practiceFields(trackerUserId(user), counts) }];
  });
  return { list, total: ranked.length, page, pageSize };
};

export const findUserById = async (id: string) => {
  return await User.findById(id).select('-password');
};

export const updateUser = async (id: string, updateData: Partial<IUser>) => {
  updateData = memberFields(updateData);
  // 如果更新包含密码，需要重新加密
  if (updateData.password) {
    updateData.password = await hashPassword(updateData.password);
  }
  return await User.findByIdAndUpdate(id, updateData, { new: true, runValidators: true }).select('-password');
};

export const updateVjudgeAccount = (id: string, vjudge: string) => User.findByIdAndUpdate(
  id, { $set: { 'ojInfo.vjudge': vjudge } }, { new: true, runValidators: true },
).select('ojInfo associationOjSyncedAt').lean();

export const batchUpdateTrainingTeam = async (userIds: string[], trainingTeam: string) => {
  return await User.updateMany(
    { _id: { $in: userIds }, role: { $ne: 'Teacher' } },
    { $set: { trainingTeam } },
    { runValidators: true }
  );
};

export const batchUpdateMembers = async (
  identifiers: { userIds?: string[]; studentIds?: string[] },
  changes: { status?: 'Active' | 'Retired'; trainingTeam?: 'First' | 'Second' },
) => {
  const byStudentId = Boolean(identifiers.studentIds);
  const requested = [...new Set(identifiers.studentIds || identifiers.userIds || [])];
  const query = byStudentId ? { studentId: { $in: requested } } : { _id: { $in: requested } };
  const users = await User.find(query).select('_id studentId username role status trainingTeam');
  const keyFor = (user: any) => byStudentId ? user.studentId : String(user._id);
  const found = new Set(users.map(keyFor));
  const protectedUsers = users.filter(user => user.role === 'Teacher' || isSystemAccount(user.username));
  const eligible = users.filter(user => user.role !== 'Teacher' && !isSystemAccount(user.username));
  const fields = Object.entries(changes);
  const alreadySet = eligible.filter(user => fields.every(([key, value]) => user.get(key) === value));
  const needsUpdate = eligible.filter(user => fields.some(([key, value]) => user.get(key) !== value));
  // Exclude unchanged members so timestamps do not turn a repeated submission
  // into a false positive in MongoDB's modifiedCount.
  const result = needsUpdate.length ? await User.updateMany(
    { _id: { $in: needsUpdate.map(user => user._id) }, role: { $ne: 'Teacher' },
      $or: fields.map(([key, value]) => ({ [key]: { $ne: value } })) },
    { $set: changes },
    { runValidators: true },
  ) : { matchedCount: 0, modifiedCount: 0 };
  return {
    identifierType: byStudentId ? 'studentId' : 'userId',
    requestedCount: requested.length,
    matchedCount: alreadySet.length + result.matchedCount,
    modifiedCount: result.modifiedCount,
    unchangedCount: alreadySet.length + result.matchedCount - result.modifiedCount,
    notFound: requested.filter(id => !found.has(id)),
    protected: protectedUsers.map(keyFor),
    changedDuringUpdateCount: needsUpdate.length - result.matchedCount,
  };
};

export const findActiveUsersForExport = async (query: PracticeQuery = {}) => {
  const range = practiceDateRange(query);
  const members = await User.find({ status: 'Active', role: { $ne: 'Teacher' } })
    .select('-password -__v -problemNumber -ojStats')
    .sort({ trainingTeam: 1, grade: 1, studentId: 1 })
    .lean();
  const counts = await loadMemberPractice(members, range);
  return members.map(member => ({ ...member, ...practiceFields(trackerUserId(member), counts) }));
};

export const deleteUser = async (studentId: string) => {
  return await User.findOneAndDelete({ studentId });
};
