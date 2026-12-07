import axios from 'axios';
import { getIntegrationKey } from './integration-keys.service';

const TRACKER_API = 'https://www.cwnupaa.com/api/external/tracker';

export class TrackerError extends Error {
  constructor(message: string, public status = 502) { super(message); }
}

export class TrackerUserNotFoundError extends TrackerError {}

export const trackerUserId = (user: {
  studentId: string;
  associationIdentity?: { userId: string; studentId: string };
}) => {
  const identity = user.associationIdentity;
  return identity && identity.studentId === user.studentId && /^[1-9]\d{0,18}$/.test(identity.userId)
    ? identity.userId : null;
};

export const getTrackerApiKey = async () => {
  const key = await getIntegrationKey('CWNUPAA_CP_TRACKER_API_KEY');
  if (!key) throw new TrackerError('协会官网 CP Tracker 尚未配置 API Key，请联系管理员', 503);
  return key;
};

export const trackerPlatform = (platform: string) => platform === 'CWNU' ? 'CWNUOJ' : platform;
export const websiteTrackerPlatform = (platform: string) => platform === 'CWNUOJ' ? 'CWNU' : platform;

export const readAssociationTracker = async (path: string, apiKey: string, payload?: object) => {
  const options = {
    headers: { Accept: 'application/json', 'X-API-Key': apiKey },
    timeout: 15000,
    maxRedirects: 0,
    maxContentLength: 8 * 1024 * 1024,
    validateStatus: () => true,
  };
  let response;
  try {
    response = payload === undefined
      ? await axios.get(`${TRACKER_API}${path}`, options)
      : await axios.post(`${TRACKER_API}${path}`, payload, options);
  } catch {
    throw new TrackerError('暂时无法连接协会官网 CP Tracker，请稍后重试');
  }
  const { status, data: envelope } = response;
  const codes = [status, envelope?.code];
  if (codes.includes(401) || codes.includes(403)) {
    throw new TrackerError('协会官网 CP Tracker 的 API Key 无效或缺少「CP Tracker数据获取」权限，请联系管理员', 503);
  }
  if (status === 404 && envelope?.code === 404 && envelope.msg === '官网用户不存在') {
    throw new TrackerUserNotFoundError('协会官网找不到该绑定账号的 CP Tracker，请确认官网账号后重试');
  }
  if (codes.includes(404) && path !== '/practice-counts') {
    throw new TrackerError('协会官网找不到该绑定账号的 CP Tracker，请确认官网账号后重试');
  }
  if ((status !== undefined && status !== 200) || envelope?.code !== 200 || !envelope.data) {
    throw new TrackerError('协会官网 CP Tracker 暂时无法读取，请稍后重试');
  }
  return envelope.data;
};
