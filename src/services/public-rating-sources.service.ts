import axios from 'axios';

const websiteBadges = 'https://www.cwnupaa.com/api/rating/badges';
const ojProfiles = 'https://oj.cwnupaa.com/user/';
const maxWebsiteId = '9223372036854775807';
type Ratings = Map<string, number | null>;

const isScore = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function isWebsiteId(id: string) {
  return typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id)
    && (id.length < maxWebsiteId.length || id <= maxWebsiteId);
}

const requestOptions = {
  headers: { Accept: 'application/json' },
  timeout: 12000,
  maxRedirects: 0,
  maxContentLength: 16 * 1024 * 1024,
  responseType: 'text' as const,
};

function parseBadges(text: string) {
  // The website serializes SQL BIGINT IDs as JSON numbers. Use the original
  // token for large IDs, so two neighboring accounts can never round to one.
  return JSON.parse(text, (key: string, value: unknown, context?: { source?: string }) => {
    if (key !== 'userId' || typeof value !== 'number') return value;
    if (context?.source) {
      if (isWebsiteId(context.source)) return context.source;
    } else if (Number.isSafeInteger(value) && value > 0) return String(value);
    throw new Error('Cannot read the exact website user ID');
  });
}

async function readWebsiteBatch(ids: string[]): Promise<Ratings> {
  const response = await axios.get(websiteBadges, { ...requestOptions, params: { ids: ids.join(',') } });
  if (response.status !== 200) throw new Error('Website Rating request failed');
  const body = parseBadges(response.data);
  if (body?.code !== 200 || !Array.isArray(body.data)) throw new Error('Invalid website Rating response');

  // A complete successful response omits nonexistent users. An identified
  // malformed or duplicate row is inconclusive for that particular user.
  const result: Ratings = new Map(ids.map(id => [id, null]));
  const requested = new Set(ids);
  const seen = new Set<string>();
  for (const row of body.data) {
    const id = row?.userId;
    if (!requested.has(id)) throw new Error('Unexpected website user ID');
    if (seen.has(id) || !isScore(row.rating) || !isScore(row.ratedCount)) result.delete(id);
    else result.set(id, row.rating);
    seen.add(id);
  }
  return result;
}

async function readOjProfile([id]: string[]): Promise<Ratings> {
  const response = await axios.get(ojProfiles + id, {
    ...requestOptions, validateStatus: status => status === 200 || status === 404,
  });
  const body = JSON.parse(response.data);
  if (response.status === 404 && body?.error?.name === 'UserNotFoundError') return new Map([[id, null]]);
  if (response.status !== 200 || body?.error || !Number.isSafeInteger(body?.udoc?._id)
    || String(body.udoc._id) !== id || !isScore(body.udoc.rating)) {
    throw new Error('Invalid OJ Rating response');
  }
  return new Map([[id, body.udoc.rating]]);
}

async function collectRatings(ids: string[], batchSize: number, concurrency: number,
  read: (batch: string[]) => Promise<Ratings>): Promise<Ratings> {
  const unique = [...new Set(ids)];
  const result: Ratings = new Map();
  const batches: string[][] = [];
  for (let index = 0; index < unique.length; index += batchSize) {
    batches.push(unique.slice(index, index + batchSize));
  }
  for (let index = 0; index < batches.length; index += concurrency) {
    const responses = await Promise.allSettled(batches.slice(index, index + concurrency).map(read));
    for (const response of responses) {
      if (response.status === 'fulfilled') {
        for (const [id, rating] of response.value) result.set(id, rating);
      }
    }
  }
  return result;
}

export const fetchWebsiteRatings = (ids: string[]) =>
  collectRatings(ids.filter(isWebsiteId), 100, 2, readWebsiteBatch);

export const fetchOjRatings = (ids: string[]) =>
  collectRatings(ids.filter(id => isWebsiteId(id) && Number.isSafeInteger(Number(id))), 1, 4, readOjProfile);
