import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { syncWebsitePractice } from '../services/website-practice.service';

dotenv.config({ path: ['.env.local', '.env'], quiet: true });

async function main() {
  if (process.argv.slice(2).some(arg => arg !== '--dry-run')) {
    console.error('用法：sync-website-practice [--dry-run]');
    process.exitCode = 2;
    return;
  }
  if (!process.env.MONGO_URI) throw new Error('Missing database configuration');
  await mongoose.connect(process.env.MONGO_URI, { autoCreate: false, autoIndex: false });
  const dryRun = process.argv.includes('--dry-run');
  const result = await syncWebsitePractice({ dryRun });
  console.log(JSON.stringify({ mode: dryRun ? 'dry-run' : 'update', ...result }));
  if (result.failed) process.exitCode = 1;
}

main().catch(() => {
  console.error('官网刷题统计同步失败，请检查数据库连接及官网 CP Tracker 配置');
  process.exitCode = 1;
}).finally(() => mongoose.disconnect());
