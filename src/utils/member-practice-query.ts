import { TrackerError } from '../services/association-tracker.service';

const DAY = 86_400_000;
const SHANGHAI_OFFSET = 8 * 3_600_000;

function dateStart(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) {
    throw new TrackerError('刷题量日期请使用 YYYY-MM-DD 格式', 400);
  }
  const millis = Date.parse(value + 'T00:00:00.000Z');
  if (!Number.isFinite(millis) || new Date(millis).toISOString().slice(0, 10) !== value) {
    throw new TrackerError('刷题量日期无效', 400);
  }
  return millis - SHANGHAI_OFFSET;
}

export function practiceDateRange(query: { startDate?: unknown; endDate?: unknown }) {
  if (query.startDate === undefined && query.endDate === undefined) return undefined;
  if (query.startDate === undefined || query.endDate === undefined) {
    throw new TrackerError('请选择刷题量的开始日期和结束日期', 400);
  }
  const start = dateStart(query.startDate);
  const end = dateStart(query.endDate);
  if (start > end) throw new TrackerError('开始日期不能晚于结束日期', 400);
  // The website counts records in [startAt, endAt). Include the whole last day.
  return { startAt: new Date(start).toISOString(), endAt: new Date(end + DAY).toISOString() };
}

const roleOrder = new Map(['Captain', 'Vice-Captain', 'Student-Coach', 'Member'].map((role, i) => [role, i]));

export function practiceOrder(direction: unknown) {
  if (direction !== undefined && direction !== 'asc' && direction !== 'desc') {
    throw new TrackerError('请选择有效的刷题量排序方式', 400);
  }
  type Row = { role: string; studentId: string; websitePracticeCount: number | null };
  return (a: Row, b: Row) => {
    if (!direction) {
      const roles = (roleOrder.get(a.role) ?? 99) - (roleOrder.get(b.role) ?? 99);
      if (roles) return roles;
    }
    const left = a.websitePracticeCount, right = b.websitePracticeCount;
    if (left === null && right !== null) return 1;
    if (right === null && left !== null) return -1;
    const counts = (left ?? 0) - (right ?? 0);
    return (direction === 'asc' ? counts : -counts) || a.studentId.localeCompare(b.studentId);
  };
}
