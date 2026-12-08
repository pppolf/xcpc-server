export const gradeMessage = '年级请填写 1000 至 9999 的四位年份，如 2026';
export class InvalidMemberGradeError extends Error {}

export function parseMemberGrade(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 1000 && value <= 9999 ? value : null;
  }
  if (typeof value !== 'string') return null;
  const match = /^([1-9][0-9]{3})级?$/u.exec(value.trim());
  return match ? Number(match[1]) : null;
}

export function requireMemberGrade(value: unknown): number {
  const grade = parseMemberGrade(value);
  if (grade === null) throw new InvalidMemberGradeError(gradeMessage);
  return grade;
}
