import dotenv from 'dotenv';
dotenv.config({ path: ['.env.local', '.env'] });

import mongoose from 'mongoose';
import { syncTrainingHistory } from '../services/training-sync.service';

const main = async () => {
  if (!process.env.MONGO_URI) throw new Error('数据库连接未配置');
  await mongoose.connect(process.env.MONGO_URI);
  const result = await syncTrainingHistory();
  console.log(JSON.stringify(result));
  if (result.failed.length) process.exitCode = 1;
};

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : '历史训练同步失败');
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
