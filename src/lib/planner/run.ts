// 試算頁用：小的直接算，大的放進 Web Worker（§12.2 第 6 步）。
import { estimateSteps, optimize, TRUNCATE_FROM_WORKS, type PlanRequest, type PlanResult } from './optimize';

/** 超過這個比較次數也放進 worker（件數不多、但一次性的券很多時）。12 件＋9 張一次性券大約是 530 萬。 */
export const WORKER_FROM_STEPS = 6_000_000;

export const needsWorker = (req: PlanRequest): boolean => req.works.length >= TRUNCATE_FROM_WORKS || estimateSteps(req) > WORKER_FROM_STEPS;

export interface PlanRun {
  result: Promise<PlanResult>;
  /** 不再需要結果時呼叫（選的作品又變了）；之後 result 不會有結果。 */
  cancel: () => void;
}

export function runPlan(req: PlanRequest): PlanRun {
  if (!needsWorker(req)) return { result: Promise.resolve().then(() => optimize(req)), cancel: () => undefined };
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const result = new Promise<PlanResult>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<PlanResult>) => {
      worker.terminate();
      resolve(e.data);
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message || 'planner worker failed'));
    };
  });
  worker.postMessage(req);
  return { result, cancel: () => worker.terminate() };
}
