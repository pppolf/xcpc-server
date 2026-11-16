import axios from 'axios';

const ORIGIN = 'https://oj.cwnupaa.com';
export const schoolOjUid = (value: unknown) => {
  const uid = typeof value === 'string' ? value.trim() : '';
  if (!/^[1-9]\d*$/.test(uid) || !Number.isSafeInteger(Number(uid)))
    throw new Error('学校 OJ 用户 ID 必须为有效的数字 UID');
  return uid;
};
const request = async (urlPath: string) => {
  try {
    const response = await axios.get(`${ORIGIN}${urlPath}`, {
      timeout: 20000,
      maxRedirects: 0,
      maxContentLength: 32 * 1024 * 1024,
      headers: { Accept: 'application/json', 'User-Agent': 'CWNUPAA-XCPC-Tracker/1.0' },
    });
    return response.data;
  } catch {
    throw new Error('学校 OJ 数据暂时无法读取，请稍后重试；原有统计已保留');
  }
};
export const fetchSchoolOjCount = async (input: string) => {
  const body = await request(`/api/stats/${schoolOjUid(input)}`);
  if (!body || body.error || body.success === false || !Number.isSafeInteger(body.data) || body.data < 0) {
    throw new Error('学校 OJ 总题数响应异常，原有统计已保留');
  }
  return body.data as number;
};
