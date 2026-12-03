import axios from 'axios';
import { getTrainingTargetCount } from './training-target';
import { getTrainingSyncMembers, saveTrainingSync, type BeforeTrainingSyncSave } from './training-sync-persistence';

// 模拟请求 Vjudge 数据的函数
// 注意：Vjudge 可能有反爬虫，生产环境可能需要代理或 Cookie
export const fetchVjudgeRank = async (contestId: string) => {
  // 这里的 URL 是 Vjudge 的公开 API
  const url = `https://vjudge.net/contest/rank/single/${contestId}`;
  const res = await axios.get(url, {
    timeout: 30000,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
    }
  });
  return res.data;
};

// 解析逻辑
export const parseAndSyncRank = async (trainingDoc: any, beforeSave?: BeforeTrainingSyncSave) => {
  const users = await getTrainingSyncMembers(trainingDoc);

  // 1. 获取原始数据
  const rawData = await fetchVjudgeRank(trainingDoc.vjudgeContestId);
  
  // 2. 准备数据
  const participants = rawData?.participants;
  const submissions = rawData?.submissions;   // [ [userId, problemIdx, status, time], ... ]
  if (!participants || typeof participants !== 'object' || !Array.isArray(submissions)) {
    throw new Error('VJudge 比赛榜单不可读取，已保留历史成绩');
  }
  
  // 3. 提取所有参与者的 Handle
  const vjudgeIdToHandleMap = new Map<number, string>();
  const vjudgeStatsMap = new Map<string, any>();

  for (const key in participants) {
    const participant = participants[key];
    const name = Array.isArray(participant)
      ? participant[0]
      : participant?.type === 'user' ? participant.name : undefined;
    if (typeof name !== 'string' || !name.trim()) {
      throw new Error('VJudge 比赛参赛账号格式异常，已保留历史成绩');
    }
    const handle = name.trim().toLowerCase();
    vjudgeIdToHandleMap.set(Number(key), handle);
    vjudgeStatsMap.set(handle, { solved: 0, penalty: 0, problemStatus: {} });
  }

  // 遍历提交
  // sub: [userId, problemIndex, isStatus, time]
  // isStatus: 1=AC, 0=Fail
  submissions.forEach((sub: any[]) => {
    const [vid, pIdx, status, time] = sub;
    const handle = vjudgeIdToHandleMap.get(vid);
    if (!handle) return;
    const stats = vjudgeStatsMap.get(handle);
    if (status === 1) {
      const key = String(pIdx);
      // 如果这题之前没 AC 过，才计算
      if (!stats.problemStatus[key]) {
        stats.problemStatus[key] = { accepted: true, time };
        stats.solved++;
        stats.penalty += time; // 累加罚时
      }
    }
    
  });

  // 6. 转换为数组并计算达标情况
  // 5. 🟢 核心改变：遍历本地所有在役队员，匹配成绩
  const newRanklist = users.map(user => {
    const account = user.ojInfo?.vjudge?.trim() || '';
    
    // 尝试去 Vjudge 的统计结果里找
    const stats = vjudgeStatsMap.get(account.toLowerCase());

    let solved = 0;
    let penalty = 0;
    let problemStatus = {};

    if (stats) {
      // 找到了：该队员参加了比赛
      solved = stats.solved;
      penalty = stats.penalty;
      problemStatus = stats.problemStatus;
    } else {
      // 没找到：该队员缺席，或者没填 Vjudge 账号
      // 保持默认 0
    }

    const targetCount = getTrainingTargetCount(trainingDoc, user);

    return {
      userId: user._id,
      realName: user.realName,
      trainingTeam: user.trainingTeam,
      targetCount,
      vjudgeHandle: account,
      syncStatus: stats ? 'synced' : account ? 'not-participating' : 'unbound',
      solved: solved,
      penalty: penalty,
      isAK: solved >= trainingDoc.problemCount,
      isPassed: Boolean(stats) && solved >= targetCount,
      problemStatus: problemStatus
    };
  });

  if (rawData.begin) {
    trainingDoc.startTime = new Date(rawData.begin);
    trainingDoc.duration = Math.floor(rawData.length / 1000);
  }

  return saveTrainingSync(trainingDoc, newRanklist, beforeSave);
};
