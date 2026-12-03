import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { syncExternalRatings } from '../services/external-rating.service';

dotenv.config({ path: ['.env.local', '.env'], quiet: true });

async function main() {
  const args = process.argv.slice(2);
  const selector = /^--user-id=([a-f\d]{24})$/i;
  const userIds = args.filter(arg => selector.test(arg));
  if (args.some(arg => arg !== '--dry-run' && !selector.test(arg)) || userIds.length > 1) {
    console.error('用法：sync-external-ratings [--dry-run] [--user-id=<24位队员ID>]');
    process.exitCode = 2;
    return;
  }
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('请配置 MONGO_URI');
    process.exitCode = 2;
    return;
  }
  // Dry runs should not modify collections or indexes through model initialization.
  await mongoose.connect(mongoUri, { autoCreate: false, autoIndex: false });
  const dryRun = args.includes('--dry-run');
  const result = await syncExternalRatings({ dryRun, userId: userIds[0]?.split('=')[1] });
  console.log(JSON.stringify({ mode: dryRun ? 'dry-run' : 'update', ...result }));
  if (result.failed) process.exitCode = 1;
}

main().catch(() => {
  console.error('公开 Rating 同步失败，请检查数据库连接与上游服务');
  process.exitCode = 1;
}).finally(() => mongoose.disconnect());
