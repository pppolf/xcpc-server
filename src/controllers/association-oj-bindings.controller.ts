import type { Request, Response } from 'express';
import { syncMemberOjAccounts } from '../services/association-oj-bindings.service';
import { TrackerError } from '../services/association-tracker.service';
import { fail, success } from '../utils/response';

export const syncMyOjAccounts = async (req: Request, res: Response) => {
  const userId = req.user?.userId;
  if (!userId || !/^[a-f\d]{24}$/i.test(userId)) return fail(res, '登录已过期，请重新登录', 401, 401);
  try {
    return success(res, await syncMemberOjAccounts(userId), '协会官网 OJ 绑定已同步');
  } catch (error) {
    if (error instanceof TrackerError) return fail(res, error.message, error.status, error.status);
    return fail(res, '同步协会官网 OJ 绑定失败，请稍后重试', 500, 500);
  }
};
