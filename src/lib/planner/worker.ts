import '../zod-setup';
// §12.2 第 6 步：件數多時在 Web Worker 裡計算，畫面不會卡住。只由 run.ts 建立，一個 worker 只算一次。
import { optimize, type PlanRequest } from './optimize';

self.onmessage = (e: MessageEvent<PlanRequest>) => {
  self.postMessage(optimize(e.data));
};
