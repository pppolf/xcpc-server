const beijingOffset = 8 * 60 * 60 * 1000;

export const formatTrainingSyncDeadline = (deadline?: Date | null): string | null =>
  deadline ? new Date(deadline.getTime() + beijingOffset).toISOString().slice(0, 19).replace('T', ' ') : null;

export const parseTrainingSyncDeadline = (value: unknown): Date | null => {
  if (value === null) return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
    const deadline = new Date(`${value.replace(' ', 'T')}+08:00`);
    if (Number.isFinite(deadline.getTime()) && formatTrainingSyncDeadline(deadline) === value) return deadline;
  }
  throw new Error('请选择有效的自动同步截止时间');
};
