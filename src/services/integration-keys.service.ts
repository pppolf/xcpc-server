import GlobalSetting from '../models/global-setting.model';

const keyDescriptions = {
  CWNUPAA_APP_KEY: '协会官网外部登录 appKey，仅供后端使用',
  VP_HISTORY_API_KEY: 'VP System 历史数据只读 API Key',
  CWNUPAA_CP_TRACKER_API_KEY: '协会官网 CP Tracker 数据只读 API Key',
};

export type IntegrationKeyName = keyof typeof keyDescriptions;
export const getIntegrationKey = async (key: IntegrationKeyName) => {
  const setting = await GlobalSetting.findOne({ key }).lean();
  // System management is authoritative; environment values support the upgrade.
  if (typeof setting?.value === 'string' && setting.value.trim()) return setting.value.trim();
  return process.env[key]?.trim() || '';
};
export const initIntegrationKeys = async () => {
  for (const [key, description] of Object.entries(keyDescriptions)) {
    const value = process.env[key]?.trim();
    if (value)
      await GlobalSetting.findOneAndUpdate(
        { key },
        {
          $setOnInsert: {
            value,
            description,
          },
        },
        { upsert: true },
      );
  }
};
