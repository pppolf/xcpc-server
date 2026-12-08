import mongoose, { Schema, Document } from 'mongoose';
import { requireMemberGrade } from '../utils/member-grade';

// 1. 定义接口 (Interface)
export interface IUser extends Document {
  username: string;
  password?: string;
  realName: string;
  gender: string;
  college: string;
  professional: string;
  grade: number;
  studentId: string;
  phone: string;
  idCard: string;
  email: string;
  tsize: string;
  avatar: string;
  role: string;
  status: string;
  trainingTeam: string;
  associationIdentity?: {
    userId: string;
    account: string;
    studentId: string;
    verifiedAt: Date;
  };
  associationOjSyncedAt?: Date | null;
  associationOjSyncedUserId?: string | null;
  ojInfo: {
    cf: string;
    at: string;
    nc: string;
    lg: string;
    cwnuoj: string;
    vjudge: string;
  };
  problemNumber: number;
  rating: number;
  ratingInfo?: {
    websiteId: string | null;
    ojUid: string | null;
    website: number | null;
    cwnuoj: number | null;
    syncedAt: Date | null;
    checkedAt: Date;
  };
  ojStats: {
    codeforces: number;
    atcoder: number;
    nowcoder: number;
    luogu: number;
    cwnuoj: number;
    lastUpdate: Date;
  };
}

// 2. 定义 Schema
const UserSchema: Schema = new Schema(
  {
    username: { type: String, required: true, unique: true },
    password: { type: String, required: true, select: false }, // select: false 默认不查密码
    realName: { type: String, required: true },
    gender: { type: String, required: true },
    college: { type: String, required: true },
    professional: { type: String, required: true },
    grade: { type: Number, required: true, cast: requireMemberGrade },
    studentId: { type: String, required: true, unique: true },
    phone: { type: String, required: true },
    idCard: { type: String, required: true },
    email: { type: String, required: true },
    tsize: { type: String, required: true },
    avatar: { type: String, default: '',},
    role: { type: String, default: 'Member' },
    status: { type: String, default: 'Active' },
    trainingTeam: { type: String, enum: ['First', 'Second'], default: 'Second' },
    // Association website identity is supplied only by a verified website login.
    // It is unrelated to ojInfo.cwnuoj (the school's Hydro OJ numeric UID).
    associationIdentity: {
      type: new Schema({
        userId: { type: String, required: true },
        account: { type: String, required: true },
        studentId: { type: String, required: true },
        verifiedAt: { type: Date, required: true },
      }, { _id: false }),
      default: undefined,
    },
    associationOjSyncedAt: Date,
    associationOjSyncedUserId: String,
    ojInfo: {
      cf: { type: String, default: '' },
      at: { type: String, default: '' },
      nc: { type: String, default: '' },
      lg: { type: String, default: '' },
      cwnuoj: { type: String, default: '' },
      vjudge: { type: String, default: '' },
    },
    problemNumber: { type: Number, default: 0 },
    rating: { type: Number, default: 0, index: -1 },
    ratingInfo: {
      type: new Schema({
        websiteId: String, ojUid: String, website: Number, cwnuoj: Number,
        syncedAt: Date, checkedAt: Date,
      }, { _id: false }),
      default: undefined,
    },
    ojStats: {
      codeforces: { type: Number, default: 0 },
      atcoder:    { type: Number, default: 0 },
      nowcoder:   { type: Number, default: 0 },
      luogu:      { type: Number, default: 0 },
      cwnuoj:     { type: Number, default: 0 },
      lastUpdate: { type: Date, default: Date.now } 
    },
  },
  { timestamps: true }
);

// 3. 导出模型
export default mongoose.model<IUser>('User', UserSchema);
